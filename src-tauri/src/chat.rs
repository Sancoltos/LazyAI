//! Streams one reply from the engine.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::engine::Endpoint;

const SYSTEM_PROMPT: &str = "You are a helpful, friendly assistant. Answer clearly and concisely.";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Message {
    pub role: Role,
    pub content: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Text {
        text: String,
    },
    Thinking {
        text: String,
    },
    Done {
        reason: Reason,
        tokens_per_second: Option<f64>,
    },
    Error {
        message: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reason {
    Finished,
    Stopped,
    /// The context window filled up.
    Length,
}

/// Always ends by emitting exactly one `Done` or `Error`.
pub async fn stream(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    messages: &[Message],
    think: bool,
    cancel: &CancellationToken,
    mut emit: impl FnMut(Event),
) {
    let last = tokio::select! {
        biased;
        // Dropping the request closes the connection, which makes the server stop generating.
        () = cancel.cancelled() => None,
        result = run(http, endpoint, messages, think, &mut emit) => Some(result),
    };
    emit(match last {
        None => Event::Done {
            reason: Reason::Stopped,
            tokens_per_second: None,
        },
        Some(Ok(done)) => done,
        Some(Err(message)) => Event::Error { message },
    });
}

async fn run(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    messages: &[Message],
    think: bool,
    emit: &mut impl FnMut(Event),
) -> Result<Event, String> {
    const LOST: &str = "The connection to the engine was lost.";

    let mut all = vec![json!({ "role": "system", "content": SYSTEM_PROMPT })];
    all.extend(messages.iter().map(|m| json!(m)));
    let mut body = json!({ "messages": all, "stream": true });
    if !think {
        body["reasoning_effort"] = json!("none");
    }

    let response = http
        .post(format!("{}/v1/chat/completions", endpoint.base))
        .bearer_auth(&endpoint.key)
        .json(&body)
        .send()
        .await
        .map_err(|_| LOST)?;
    if !response.status().is_success() {
        let body: Value = response.json().await.unwrap_or_default();
        return Err(explain(&body["error"]));
    }

    let mut chunks = response.bytes_stream();
    let mut lines = Lines::default();
    let mut reason = None;
    let mut speed = None;
    while let Some(chunk) = chunks.next().await {
        for line in lines.push(&chunk.map_err(|_| LOST)?) {
            let Some((field, data)) = line.split_once(':') else {
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" {
                return Ok(Event::Done {
                    reason: reason.unwrap_or(Reason::Finished),
                    tokens_per_second: speed,
                });
            }
            let Ok(value) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if field == "error" {
                return Err(explain(&value));
            }
            if value.get("error").is_some_and(|e| !e.is_null()) {
                return Err(explain(&value["error"]));
            }
            let choice = &value["choices"][0];
            let text = |key: &str| {
                choice["delta"][key]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .map(String::from)
            };
            if let Some(text) = text("reasoning_content") {
                emit(Event::Thinking { text });
            }
            if let Some(text) = text("content") {
                emit(Event::Text { text });
            }
            if let Some(why) = choice["finish_reason"].as_str() {
                reason = Some(if why == "length" {
                    Reason::Length
                } else {
                    Reason::Finished
                });
            }
            if let Some(s) = value["timings"]["predicted_per_second"].as_f64() {
                speed = Some(s);
            }
        }
    }
    Err(LOST.into())
}

fn explain(error: &Value) -> String {
    if error["type"] == "exceed_context_size_error" {
        return "This conversation is too long for the model. Start a new chat to carry on.".into();
    }
    match error["message"].as_str() {
        Some(message) => format!("The engine reported a problem: {message}"),
        None => "The engine couldn't answer that message.".into(),
    }
}

/// Splits a byte stream into lines. Working in bytes until a line is complete means that a
/// character cut in half between two network chunks is never garbled.
#[derive(Default)]
struct Lines(Vec<u8>);

impl Lines {
    fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.0.extend_from_slice(chunk);
        let Some(end) = self.0.iter().rposition(|&b| b == b'\n') else {
            return Vec::new();
        };
        let rest = self.0.split_off(end + 1);
        let complete = std::mem::replace(&mut self.0, rest);
        String::from_utf8_lossy(&complete)
            .lines()
            .filter(|l| !l.is_empty())
            .map(String::from)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn lines_survive_any_chunking() {
        let input = "data: héllo 👋\n\ndata: two\r\n".as_bytes();
        for size in 1..input.len() {
            let mut lines = Lines::default();
            let got: Vec<String> = input.chunks(size).flat_map(|c| lines.push(c)).collect();
            assert_eq!(got, ["data: héllo 👋", "data: two"], "chunk size {size}");
        }
    }

    /// Serves one canned HTTP response, optionally keeping the connection open afterwards.
    async fn serve(status: &str, body: &str, hold: bool) -> Endpoint {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let reply = format!("HTTP/1.1 {status}\r\nConnection: close\r\n\r\n{body}");
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0; 8192];
            let _ = socket.read(&mut buf).await;
            socket.write_all(reply.as_bytes()).await.unwrap();
            if hold {
                std::future::pending::<()>().await;
            }
        });
        Endpoint {
            base,
            key: "k".into(),
        }
    }

    async fn collect(endpoint: Endpoint, cancel: CancellationToken) -> Vec<Event> {
        let mut events = Vec::new();
        let http = crate::engine::http_client();
        stream(&http, &endpoint, &[], false, &cancel, |e| events.push(e)).await;
        events
    }

    fn text(t: &str) -> Event {
        Event::Text { text: t.into() }
    }

    #[tokio::test]
    async fn streams_text_and_thinking() {
        let body = concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":null}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hmm\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}],\"timings\":{\"predicted_per_second\":42.5}}\n\n",
            "data: [DONE]\n\n",
        );
        let events = collect(serve("200 OK", body, false).await, Default::default()).await;
        assert_eq!(
            events,
            [
                Event::Thinking { text: "hmm".into() },
                text("Hi"),
                Event::Done {
                    reason: Reason::Length,
                    tokens_per_second: Some(42.5)
                },
            ]
        );
    }

    #[tokio::test]
    async fn a_cut_off_reply_is_an_error_not_a_finish() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n";
        let events = collect(serve("200 OK", body, false).await, Default::default()).await;
        assert_eq!(events[0], text("Hi"));
        assert!(matches!(events[1], Event::Error { .. }));
        assert_eq!(events.len(), 2);
    }

    #[tokio::test]
    async fn explains_a_full_context() {
        let body = r#"{"error":{"code":400,"type":"exceed_context_size_error","message":"x"}}"#;
        let events = collect(
            serve("400 Bad Request", body, false).await,
            Default::default(),
        )
        .await;
        assert!(
            matches!(&events[..], [Event::Error { message }] if message.contains("too long")),
            "{events:?}"
        );
    }

    #[tokio::test]
    async fn stopping_ends_an_open_stream() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n";
        let endpoint = serve("200 OK", body, true).await;
        let cancel = CancellationToken::new();
        let later = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            later.cancel();
        });
        assert_eq!(
            collect(endpoint, cancel).await,
            [
                text("Hi"),
                Event::Done {
                    reason: Reason::Stopped,
                    tokens_per_second: None
                }
            ]
        );
    }
}

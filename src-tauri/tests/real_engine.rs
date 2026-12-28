//! Runs the bundled engine with a real model. Skipped unless LAZYAI_TEST_MODEL points to one:
//!   LAZYAI_TEST_MODEL=path/to/small.gguf cargo test --test real_engine

use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use lazyai_lib::{
    chat::{self, Event, Message, Reason, Role},
    engine::{Engine, Status},
};
use tokio_util::sync::CancellationToken;

fn engine() -> Engine {
    Engine::new(
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine"),
        |_| {},
    )
}

async fn settled(engine: &Engine) -> Status {
    let start = Instant::now();
    loop {
        match engine.status() {
            Status::Loading { .. } | Status::None => {
                assert!(
                    start.elapsed() < Duration::from_secs(60),
                    "engine never settled"
                )
            }
            status => return status,
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn user(content: &str) -> Vec<Message> {
    vec![Message {
        role: Role::User,
        content: content.into(),
    }]
}

#[tokio::test(flavor = "multi_thread")]
async fn chats_stops_and_shuts_down() {
    let Some(model) = std::env::var_os("LAZYAI_TEST_MODEL") else {
        eprintln!("skipped: LAZYAI_TEST_MODEL is not set");
        return;
    };
    let engine = Arc::new(engine());
    engine.load(model.as_ref()).await;
    let status = settled(&engine).await;
    assert!(matches!(status, Status::Ready { .. }), "{status:?}");
    let endpoint = engine.endpoint().await.unwrap();

    // The API key is enforced.
    let url = format!("{}/v1/chat/completions", endpoint.base);
    let refused = engine.http().post(url).body("{}").send().await.unwrap();
    assert_eq!(refused.status(), 401);

    // A normal reply streams and finishes, with no thinking when it's switched off.
    let mut events = Vec::new();
    let none = CancellationToken::new();
    chat::stream(
        engine.http(),
        &endpoint,
        &user("Say hello."),
        false,
        &none,
        |e| events.push(e),
    )
    .await;
    assert!(events.len() > 1, "{events:?}");
    assert!(
        events.iter().all(|e| !matches!(e, Event::Thinking { .. })),
        "{events:?}"
    );
    assert!(
        matches!(
            events.last(),
            Some(Event::Done {
                reason: Reason::Finished,
                ..
            })
        ),
        "{events:?}"
    );

    // Stopping early frees the engine for the next message straight away.
    let cancel = CancellationToken::new();
    let mut count = 0;
    chat::stream(
        engine.http(),
        &endpoint,
        &user("Count from 1 to 2000."),
        false,
        &cancel,
        |e| {
            count += 1;
            if count == 10 {
                cancel.cancel();
            }
            if let Event::Done { reason, .. } = e {
                assert_eq!(reason, Reason::Stopped);
            }
        },
    )
    .await;
    let again = Instant::now();
    let mut first = None;
    chat::stream(
        engine.http(),
        &endpoint,
        &user("Say hi."),
        false,
        &none,
        |_| {
            first.get_or_insert(again.elapsed());
        },
    )
    .await;
    assert!(
        first.unwrap() < Duration::from_secs(5),
        "engine was still busy: {first:?}"
    );

    // An over-long prompt gives a clear message.
    let mut last = None;
    chat::stream(
        engine.http(),
        &endpoint,
        &user(&"word ".repeat(20_000)),
        false,
        &none,
        |e| last = Some(e),
    )
    .await;
    assert!(
        matches!(&last, Some(Event::Error { message }) if message.contains("too long")),
        "{last:?}"
    );

    // After shutdown nothing is listening any more.
    engine.shutdown().await;
    assert_eq!(engine.status(), Status::None);
    assert!(engine
        .http()
        .get(format!("{}/health", endpoint.base))
        .send()
        .await
        .is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_broken_model_is_reported() {
    let path = std::env::temp_dir().join(format!("lazyai-broken-{}.gguf", std::process::id()));
    std::fs::write(
        &path,
        [b"GGUF\x03\0\0\0".as_slice(), &[0xff; 4096]].concat(),
    )
    .unwrap();
    let engine = engine();
    engine.load(&path).await;
    let status = settled(&engine).await;
    std::fs::remove_file(&path).unwrap();
    assert!(matches!(status, Status::Failed { .. }), "{status:?}");
}

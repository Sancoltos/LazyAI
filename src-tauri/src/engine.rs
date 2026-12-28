//! Starts, watches and stops the bundled llama.cpp server.

use std::{
    collections::VecDeque,
    net::TcpListener,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::Serialize;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    process::{Child, Command},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

/// Context window in tokens. Fixed for now; step 2 sizes it to the hardware.
const CONTEXT: &str = "8192";
/// Prompt cache in RAM (MiB). The server's own default of 8 GB is far too much for a desktop.
const PROMPT_CACHE: &str = "1024";
const LOG_LINES: usize = 200;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Status {
    None,
    Loading { model: String },
    Ready { model: String },
    Failed { model: String, message: String },
}

/// Where to reach the running engine. The key is new for every launch.
#[derive(Clone)]
pub struct Endpoint {
    pub base: String,
    pub key: String,
}

struct Running {
    endpoint: Endpoint,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

type Log = Arc<Mutex<VecDeque<String>>>;
type OnStatus = Arc<dyn Fn(&Status) + Send + Sync>;

pub struct Engine {
    dir: PathBuf,
    http: reqwest::Client,
    status: Arc<Mutex<Status>>,
    on_status: OnStatus,
    /// Async lock, so that loads and stops happen strictly one after another.
    running: tokio::sync::Mutex<Option<Running>>,
}

impl Engine {
    pub fn new(dir: PathBuf, on_status: impl Fn(&Status) + Send + Sync + 'static) -> Self {
        Self {
            dir,
            http: http_client(),
            status: Arc::new(Mutex::new(Status::None)),
            on_status: Arc::new(on_status),
            running: tokio::sync::Mutex::new(None),
        }
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// The engine's address, once the model is ready.
    pub async fn endpoint(&self) -> Option<Endpoint> {
        let running = self.running.lock().await;
        match self.status() {
            Status::Ready { .. } => running.as_ref().map(|r| r.endpoint.clone()),
            _ => None,
        }
    }

    /// Replaces any running engine with one serving `model`. Returns as soon as the process has
    /// started; progress arrives through the status callback.
    pub async fn load(&self, model: &Path) {
        let mut running = self.running.lock().await;
        stop(&mut running).await;

        let name = model
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let set_status = {
            let (status, on_status) = (self.status.clone(), self.on_status.clone());
            move |s: Status| {
                *status.lock().unwrap() = s.clone();
                on_status(&s);
            }
        };
        set_status(Status::Loading {
            model: name.clone(),
        });

        let started = crate::gguf::check(model).and_then(|()| self.spawn(model));
        let (child, endpoint) = match started {
            Ok(ok) => ok,
            Err(message) => {
                return set_status(Status::Failed {
                    model: name,
                    message,
                })
            }
        };
        let token = CancellationToken::new();
        let task = tokio::spawn(supervise(
            child,
            endpoint.clone(),
            self.http.clone(),
            token.clone(),
            name,
            set_status,
        ));
        *running = Some(Running {
            endpoint,
            stop: token,
            task,
        });
    }

    pub async fn shutdown(&self) {
        stop(&mut *self.running.lock().await).await;
    }

    fn spawn(&self, model: &Path) -> Result<(Child, Endpoint), String> {
        let internal = |what: &str, e: &dyn std::fmt::Display| format!("{what} ({e}).");
        let port = free_port().map_err(|e| internal("No local port was available", &e))?;
        let key = random_key().map_err(|e| internal("A secure key couldn't be created", &e))?;
        let exe = self
            .dir
            .join(format!("llama-server{}", std::env::consts::EXE_SUFFIX));

        let mut cmd = Command::new(exe);
        // Settings left in the user's environment must not be able to change how we run.
        for (name, _) in std::env::vars_os() {
            if name
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("LLAMA_")
            {
                cmd.env_remove(name);
            }
        }
        cmd.arg("--model")
            .arg(model)
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            .args(["--ctx-size", CONTEXT, "--parallel", "1"])
            .args(["--cache-ram", PROMPT_CACHE])
            .args(["--cors-origins", "localhost"])
            .args(["--offline", "--no-ui", "--no-slots"])
            // Passed by environment because other programs can read command lines.
            .env("LLAMA_API_KEY", &key)
            // On NVIDIA cards this feature saves milliseconds per message, but makes the driver
            // compile shaders for about 25 seconds the first time instead of about 5.
            .env("GGML_VK_DISABLE_COOPMAT2", "1")
            .current_dir(&self.dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let child = cmd
            .spawn()
            .map_err(|e| internal("The engine couldn't be started", &e))?;
        #[cfg(windows)]
        if let Err(e) = tie_to_app(&child) {
            eprintln!("engine is not tied to the app's lifetime: {e}");
        }
        let endpoint = Endpoint {
            base: format!("http://127.0.0.1:{port}"),
            key,
        };
        Ok((child, endpoint))
    }
}

async fn stop(running: &mut Option<Running>) {
    if let Some(old) = running.take() {
        old.stop.cancel();
        // Wait for it to exit so its memory is free before anything else loads.
        let _ = old.task.await;
    }
}

async fn supervise(
    mut child: Child,
    endpoint: Endpoint,
    http: reqwest::Client,
    stop: CancellationToken,
    model: String,
    set_status: impl Fn(Status),
) {
    let log = Log::default();
    let readers = [
        child.stdout.take().map(|s| collect(s, log.clone())),
        child.stderr.take().map(|s| collect(s, log.clone())),
    ];
    let ready = async {
        wait_until_ready(&http, &endpoint).await;
        warm_up(&http, &endpoint).await;
    };
    tokio::pin!(ready);
    let mut is_ready = false;

    loop {
        tokio::select! {
            biased;
            () = stop.cancelled() => {
                let _ = child.kill().await;
                return set_status(Status::None);
            }
            exit = child.wait() => {
                for reader in readers.into_iter().flatten() {
                    let _ = tokio::time::timeout(Duration::from_secs(1), reader).await;
                }
                let log: Vec<String> = log.lock().unwrap().iter().cloned().collect();
                #[cfg(debug_assertions)]
                eprintln!("engine exited ({exit:?}):\n{}", log.join("\n"));
                let _ = exit;
                let message = explain_exit(is_ready, &log.join("\n"));
                return set_status(Status::Failed { model, message });
            }
            () = &mut ready, if !is_ready => {
                is_ready = true;
                set_status(Status::Ready { model: model.clone() });
            }
        }
    }
}

async fn wait_until_ready(http: &reqwest::Client, endpoint: &Endpoint) {
    let url = format!("{}/health", endpoint.base);
    loop {
        let reply = http.get(&url).timeout(Duration::from_secs(2)).send().await;
        if reply.is_ok_and(|r| r.status().is_success()) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Runs throwaway prompts of a few sizes. The first time a graphics card meets each size, its driver
/// spends seconds compiling shaders, and that should happen while loading rather than mid-chat.
/// Once compiled, all of this takes well under a second.
async fn warm_up(http: &reqwest::Client, endpoint: &Endpoint) {
    for (step, words) in [30, 31, 150, 600, 800].into_iter().enumerate() {
        let started = Instant::now();
        let body = serde_json::json!({
            "prompt": "river ".repeat(words),
            "n_predict": 4,
            "cache_prompt": false,
        });
        let sent = http
            .post(format!("{}/completion", endpoint.base))
            .bearer_auth(&endpoint.key)
            .json(&body)
            .send()
            .await;
        let Ok(reply) = sent else { return };
        let _ = reply.bytes().await;
        // The repeat shows the true speed. If it's slow there is no fast graphics card, so there is
        // nothing to compile and the longer prompts would only hold up every launch.
        if step == 1 && started.elapsed() > Duration::from_millis(300) {
            return;
        }
    }
}

/// Keeps the engine's latest output in memory only, for explaining failures. Never written to disk.
fn collect(stream: impl AsyncRead + Unpin + Send + 'static, log: Log) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut reader = BufReader::new(stream);
        let mut line = Vec::new();
        while reader.read_until(b'\n', &mut line).await.unwrap_or(0) > 0 {
            let mut log = log.lock().unwrap();
            if log.len() == LOG_LINES {
                log.pop_front();
            }
            log.push_back(String::from_utf8_lossy(&line).trim_end().to_string());
            line.clear();
        }
    })
}

fn explain_exit(was_ready: bool, log: &str) -> String {
    let log = log.to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| log.contains(n));
    if has(&[
        "outofdevicememory",
        "outofhostmemory",
        "out of memory",
        "failed to allocate",
        "unable to allocate",
        "bad_alloc",
    ]) {
        "This model needs more memory than is available. Close other apps or choose a smaller model."
    } else if has(&["unknown model architecture", "unknown pre-tokenizer"]) {
        "This version of LazyAI doesn't support this type of model yet."
    } else if has(&["corrupted or incomplete", "not within the file bounds"]) {
        "This model file is damaged or incomplete. Try downloading it again."
    } else if was_ready {
        "The engine stopped unexpectedly. Load the model again to carry on."
    } else {
        "This model couldn't be loaded. The file may be damaged, or may not be a chat model."
    }
    .into()
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        // Never send local traffic through a system proxy, and never follow a redirect elsewhere.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("HTTP client")
}

fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

fn random_key() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Puts the engine in a job object that Windows closes when the app ends for any reason,
/// so a crash can't leave a model loaded in the background.
#[cfg(windows)]
fn tie_to_app(child: &Child) -> Result<(), String> {
    use std::sync::OnceLock;
    use win32job::{ExtendedLimitInfo, Job};

    static JOB: OnceLock<Result<Job, String>> = OnceLock::new();
    let job = JOB.get_or_init(|| {
        let mut limits = ExtendedLimitInfo::new();
        limits.limit_kill_on_job_close();
        Job::create_with_limit_info(&limits).map_err(|e| e.to_string())
    });
    let handle = child.raw_handle().ok_or("engine already exited")?;
    job.as_ref()
        .map_err(Clone::clone)?
        .assign_process(handle as isize)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_long_and_unique() {
        let (a, b) = (random_key().unwrap(), random_key().unwrap());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
    }

    #[test]
    fn failures_are_explained() {
        let explain = |log| explain_exit(false, log);
        assert!(
            explain("ggml_vulkan: vk::Device::allocateMemory: ErrorOutOfDeviceMemory")
                .contains("more memory")
        );
        assert!(explain("error: unknown model architecture: 'foo'").contains("doesn't support"));
        assert!(
            explain("tensor 'x' data is not within the file bounds, model is corrupted")
                .contains("damaged or incomplete")
        );
        assert!(explain("").contains("couldn't be loaded"));
        assert!(explain_exit(true, "").contains("stopped unexpectedly"));
    }
}

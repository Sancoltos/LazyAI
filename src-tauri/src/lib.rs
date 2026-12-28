pub mod chat;
pub mod engine;
mod gguf;
mod window;

use std::sync::Mutex;

use tauri::{ipc::Channel, AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

use engine::{Engine, Status};

/// Cancels the reply in progress. Replaced each time a new one starts.
#[derive(Default)]
struct Generation(Mutex<CancellationToken>);

impl Generation {
    fn start(&self) -> CancellationToken {
        let token = CancellationToken::new();
        std::mem::replace(&mut *self.0.lock().unwrap(), token.clone()).cancel();
        token
    }

    fn stop(&self) {
        self.0.lock().unwrap().cancel();
    }
}

/// The file dialog runs here rather than in the interface, so the interface can never ask for
/// an arbitrary path.
#[tauri::command]
async fn pick_model(app: AppHandle, engine: State<'_, Engine>) -> Result<(), String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Choose a model")
        .add_filter("GGUF models", &["gguf"])
        .blocking_pick_file();
    if let Some(file) = picked {
        let path = file.into_path().map_err(|e| e.to_string())?;
        app.state::<Generation>().stop();
        engine.load(&path).await;
    }
    Ok(())
}

#[tauri::command]
fn engine_status(engine: State<'_, Engine>) -> Status {
    engine.status()
}

#[tauri::command]
async fn send_message(
    messages: Vec<chat::Message>,
    think: bool,
    on_event: Channel<chat::Event>,
    engine: State<'_, Engine>,
    generation: State<'_, Generation>,
) -> Result<(), String> {
    let cancel = generation.start();
    let endpoint = engine
        .endpoint()
        .await
        .ok_or("The model isn't ready yet.")?;
    chat::stream(
        engine.http(),
        &endpoint,
        &messages,
        think,
        &cancel,
        |event| {
            // If the window has gone away there is nobody left to generate for.
            if on_event.send(event).is_err() {
                cancel.cancel();
            }
        },
    )
    .await;
    Ok(())
}

#[tauri::command]
fn stop_generation(generation: State<'_, Generation>) {
    generation.stop();
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            pick_model,
            engine_status,
            send_message,
            stop_generation
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = app.path().resource_dir()?.join("engine");
            app.manage(Engine::new(dir, move |status| {
                let _ = handle.emit("engine-status", status);
            }));
            app.manage(Generation::default());
            window::create(app.handle())?;

            // Development shortcut so tests can skip the file dialog.
            #[cfg(debug_assertions)]
            if let Some(model) = std::env::var_os("LAZYAI_MODEL") {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    handle.state::<Engine>().load(model.as_ref()).await;
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("LazyAI could not start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                tauri::async_runtime::block_on(app.state::<Engine>().shutdown());
            }
        });
}

//! Creates the app window with the web view's own network features switched off.

use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Url, WebviewUrl, WebviewWindowBuilder,
};

/// The interface is served from inside the app, so the web view never needs a network.
/// The proxy address is deliberately dead: anything the browser engine tries to send goes nowhere.
#[cfg(windows)]
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --proxy-server=http://127.0.0.1:9 --disable-background-networking --disable-component-update \
    --disable-domain-reliability --disable-sync --disable-breakpad --no-pings";

pub fn create(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("LazyAI")
        .inner_size(1000.0, 760.0)
        .min_inner_size(480.0, 420.0)
        // Shown once the page has loaded, to avoid a white flash.
        .visible(false)
        .incognito(true)
        .general_autofill_enabled(false)
        .on_navigation(is_own_page)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(|window, load| {
            if load.event() == PageLoadEvent::Finished {
                let _ = window.show();
            }
        });
    #[cfg(windows)]
    let builder = {
        use tauri::Manager;
        let data = app.path().app_local_data_dir()?.join("webview");
        builder.with_environment(private_environment(&data)?)
    };
    builder.build()?;
    Ok(())
}

fn is_own_page(url: &Url) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost")) => true,
        ("http", Some("localhost")) => cfg!(debug_assertions) && url.port() == Some(1420),
        _ => false,
    }
}

/// Same as Tauri's default WebView2 environment, plus our arguments and with crash uploads to
/// Microsoft turned off, which Tauri has no setting for.
#[cfg(windows)]
fn private_environment(
    data: &std::path::Path,
) -> Result<
    webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    Box<dyn std::error::Error>,
> {
    use std::sync::mpsc;
    use webview2_com::{
        CoreWebView2EnvironmentOptions, CreateCoreWebView2EnvironmentCompletedHandler,
        Microsoft::Web::WebView2::Win32::{
            CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2EnvironmentOptions,
        },
    };
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows_core::{HSTRING, PCWSTR};

    // SAFETY: this is the main thread, which the window toolkit also uses in this mode.
    // It has not got that far yet at this point, so WebView2 would otherwise refuse to start.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok()?;

    #[allow(unused_mut)]
    let mut args = BROWSER_ARGS.to_string();
    // Lets the test scripts drive and inspect the window. Not compiled into release builds.
    #[cfg(debug_assertions)]
    if let Ok(extra) = std::env::var("LAZYAI_BROWSER_ARGS") {
        args = format!("{args} {extra}");
    }

    let options = CoreWebView2EnvironmentOptions::default();
    // SAFETY: plain setters on an object this function owns.
    unsafe {
        options.set_additional_browser_arguments(args);
        options.set_is_custom_crash_reporting_enabled(true);
    }
    let (tx, rx) = mpsc::channel();
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(
        move |code, environment| {
            let _ = tx.send(code.map(|()| environment));
            Ok(())
        },
    ));
    // SAFETY: called on the main thread, and every argument outlives the call.
    unsafe {
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(data),
            &ICoreWebView2EnvironmentOptions::from(options),
            &handler,
        )?;
    }
    webview2_com::wait_with_pump(rx)??.ok_or_else(|| "WebView2 returned no environment".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_own_pages_may_load() {
        let allowed = |u: &str| is_own_page(&u.parse().unwrap());
        assert!(allowed("http://tauri.localhost/"));
        assert!(allowed("tauri://localhost/index.html"));
        assert!(!allowed("https://example.com/"));
        assert!(!allowed("http://tauri.localhost.example.com/"));
        assert!(!allowed("http://localhost:8080/"));
        assert!(!allowed("file:///C:/Windows/win.ini"));
    }
}

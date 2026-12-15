/// Start-up of the local server (the sidecar): free its port, start it, wait for it,
/// and keep a plain-language reason when any of that fails, for the window to show.
///
/// The port is fixed (11420). Something may already hold it:
/// - a Skima server left running by a crash or a force-quit, possibly from an older
///   version after an update (macOS and Linux; the Windows installer stops it, #129);
/// - another program.
///
/// From 1.6.1 only one Skima window runs at a time (single-instance plugin), so a
/// Skima server already on the port is normally not a live window's own: it is
/// stopped and started again. During the move from 1.6.0 or earlier it can be: an
/// old window without the plugin may still be open (a macOS bundle replaced without
/// reopening, an old AppImage next to the .deb). That window loses its server; the
/// log says so, and closing it and using the new one is the way out.
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

/// What answers on the port, judged from its HTTP replies.
#[derive(Debug, PartialEq, Eq)]
pub enum PortHolder {
    /// Nothing listens.
    Free,
    /// A Skima server; the version when it reports one (1.6.0 and later do).
    Skima(Option<String>),
    /// Something that is not Skima.
    Other,
}

fn addr(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

pub fn port_is_open(port: u16) -> bool {
    TcpStream::connect_timeout(&addr(port), Duration::from_millis(500)).is_ok()
}

/// A plain HTTP/1.0 GET on loopback; the body, or None when nothing answers.
fn http_get(port: u16, path: &str) -> Option<String> {
    let mut stream = TcpStream::connect_timeout(&addr(port), Duration::from_millis(500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .ok()?;
    let request = format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut raw = Vec::new();
    let _ = stream.take(64 * 1024).read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw).into_owned();
    Some(match text.split_once("\r\n\r\n") {
        Some((_, body)) => body.to_string(),
        None => text,
    })
}

/// The version in a /api/checkin-status body: `"version":"1.6.0"`.
pub fn version_from_status(body: &str) -> Option<String> {
    let rest = body.split_once("\"version\"")?.1;
    let rest = rest
        .trim_start()
        .strip_prefix(':')?
        .trim_start()
        .strip_prefix('"')?;
    let version = rest.split('"').next()?;
    (!version.is_empty()).then(|| version.to_string())
}

/// Whether a /api/config body is Skima's (every version answers it with isSetup).
pub fn is_skima_config(body: &str) -> bool {
    body.contains("\"isSetup\"")
}

pub fn identify(port: u16) -> PortHolder {
    if !port_is_open(port) {
        return PortHolder::Free;
    }
    if let Some(version) = http_get(port, "/api/checkin-status")
        .as_deref()
        .and_then(version_from_status)
    {
        return PortHolder::Skima(Some(version));
    }
    match http_get(port, "/api/config") {
        Some(body) if is_skima_config(&body) => PortHolder::Skima(None),
        _ => PortHolder::Other,
    }
}

/// Stop every local server process of this user. Failures (none running, another
/// user's process) are ignored: the port check that follows is what counts.
pub fn stop_leftover_servers() {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/IM", "skima-server.exe", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("pkill")
            .args(["-x", "skima-server"])
            .output();
    }
}

/// Wait until nothing listens on the port, up to `max`.
pub fn wait_until_free(port: u16, max: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < max {
        if !port_is_open(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    !port_is_open(port)
}

/// The reason shown when the port cannot be freed.
pub fn busy_port_message(port: u16, holder: &PortHolder) -> String {
    match holder {
        PortHolder::Skima(version) => format!(
            "Another Skima local server{} is still running on port {port} and could not be stopped. \
             Restart your computer, or end the \"skima-server\" process, then press Retry.",
            version
                .as_deref()
                .map(|v| format!(" (version {v})"))
                .unwrap_or_default()
        ),
        _ => format!(
            "Port {port} is in use by another program. Skima needs it for its local server. \
             Close that program, then press Retry."
        ),
    }
}

/// Make sure the port is free before starting the server. A Skima server found there
/// is stopped; anything else is reported.
pub fn free_port(port: u16) -> Result<(), String> {
    let holder = identify(port);
    match &holder {
        PortHolder::Free => return Ok(()),
        PortHolder::Skima(version) => {
            println!(
                "[Skima] A local server is already on port {port} (version {}); stopping it. \
                 A Skima window of an older version still open will lose its connection.",
                version.as_deref().unwrap_or("unknown")
            );
            stop_leftover_servers();
            if wait_until_free(port, Duration::from_secs(5)) {
                return Ok(());
            }
        }
        PortHolder::Other => {}
    }
    Err(busy_port_message(port, &holder))
}

/// The reason shown when the server process ends before it is ready.
pub fn exited_message(last_error_line: Option<&str>) -> String {
    match last_error_line {
        Some(line) if !line.trim().is_empty() => {
            format!(
                "Skima's local server stopped while starting: {}",
                line.trim()
            )
        }
        _ => "Skima's local server stopped while starting.".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn reads_the_version_from_checkin_status() {
        let body = r#"{"configured":true,"disabled":false,"off":false,"noticeSeen":true,"version":"1.6.0"}"#;
        assert_eq!(version_from_status(body), Some("1.6.0".to_string()));
        assert_eq!(
            version_from_status(r#"{"version" : "1.5.2"}"#),
            Some("1.5.2".to_string())
        );
    }

    #[test]
    fn no_version_in_other_bodies() {
        assert_eq!(version_from_status("<html>Not Found</html>"), None);
        assert_eq!(version_from_status(r#"{"version":""}"#), None);
        assert_eq!(version_from_status(r#"{"message":"Not found"}"#), None);
    }

    #[test]
    fn recognises_a_skima_config_body() {
        assert!(is_skima_config(r#"{"isSetup":true,"companyName":"Acme"}"#));
        assert!(!is_skima_config("<html>hello</html>"));
    }

    #[test]
    fn busy_port_messages_name_the_holder() {
        let skima = busy_port_message(11420, &PortHolder::Skima(Some("1.5.2".into())));
        assert!(skima.contains("version 1.5.2"), "{skima}");
        assert!(skima.contains("skima-server"), "{skima}");
        let other = busy_port_message(11420, &PortHolder::Other);
        assert!(other.contains("another program"), "{other}");
    }

    #[test]
    fn exited_message_keeps_the_server_reason() {
        assert!(
            exited_message(Some("  Failed to initialize database: disk full "))
                .ends_with("disk full")
        );
        assert_eq!(
            exited_message(None),
            "Skima's local server stopped while starting."
        );
    }

    #[test]
    fn identifies_a_free_port_and_a_non_skima_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // Answers every request with a page that is not Skima's.
        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                if let Ok((mut s, _)) = listener.accept() {
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(b"HTTP/1.0 200 OK\r\n\r\n<html>other</html>");
                }
            }
        });
        assert_eq!(identify(port), PortHolder::Other);
        server.join().unwrap();
        // Released: nothing listens there now.
        assert_eq!(identify(port), PortHolder::Free);
    }

    #[test]
    fn identifies_a_skima_server_and_its_version() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut s, _)) = listener.accept() {
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{\"version\":\"1.5.9\"}");
                }
            }
        });
        assert_eq!(identify(port), PortHolder::Skima(Some("1.5.9".into())));
        drop(server);
    }
}

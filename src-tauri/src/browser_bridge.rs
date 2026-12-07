use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const BRIDGE_ADDRESS: &str = "127.0.0.1:47831";
const MAX_BODY: usize = 128 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserDownloadRequest {
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub urls: Option<Vec<String>>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub cookies: Option<String>,
}

fn valid_media_url(raw: &str) -> bool {
    let value = raw.trim();
    if value.len() > 8192 || value.chars().any(char::is_control) {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && url_host_present(value)
}

fn url_host_present(value: &str) -> bool {
    value.split_once("://").map(|(_, rest)| {
        let host = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
        !host.is_empty() && !host.starts_with('.') && !host.contains(' ')
    }).unwrap_or(false)
}

fn cookies_belong_to_url(cookie_text: &str, url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else { return false };
    let Some(host) = parsed.host_str() else { return false };
    cookie_text.lines().filter(|line| {
        let line = line.trim_start();
        !line.trim().is_empty() && (!line.starts_with('#') || line.starts_with("#HttpOnly_"))
    })
        .all(|line| {
            let Some(domain) = line.split('\t').next() else { return false };
            let domain = domain.trim_start_matches("#HttpOnly_").trim_start_matches('.').to_ascii_lowercase();
            let host = host.to_ascii_lowercase();
            host == domain || host.ends_with(&format!(".{}", domain))
        })
}

fn trusted_request_origin(headers: &str) -> Option<&str> {
    headers.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        if !name.eq_ignore_ascii_case("origin") { return None; }
        let value = value.trim();
        (value.starts_with("chrome-extension://")
            || value == "https://open.spotify.com"
            || value == "https://xpui.app.spotify.com")
            .then_some(value)
    })
}

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str, origin: Option<&str>) {
    let cors = origin.map(|value| format!(
        "Access-Control-Allow-Origin: {}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Max-Age: 600\r\n",
        value
    )).unwrap_or_default();
    let response = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n{}\r\n{}",
        status, body.len(), cors, body
    );
    let _ = stream.write_all(response.as_bytes()).await;
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind(BRIDGE_ADDRESS).await {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("VANTA browser bridge unavailable on {}: {}", BRIDGE_ADDRESS, error);
                return;
            }
        };
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { continue };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut buffer = vec![0u8; MAX_BODY + 8192];
                let mut used = 0usize;
                loop {
                    if used == buffer.len() { break; }
                    match stream.read(&mut buffer[used..]).await {
                        Ok(0) => break,
                        Ok(n) => {
                            used += n;
                            let current = String::from_utf8_lossy(&buffer[..used]);
                            if let Some(split) = current.find("\r\n\r\n") {
                                let headers = &current[..split];
                                let request_line = headers.lines().next().unwrap_or("");
                                // Health checks and CORS preflights have no request body.
                                // Waiting for EOF here deadlocks fetch(): the browser waits
                                // for our response while this socket waits for browser EOF.
                                if request_line.starts_with("GET /health ")
                                    || request_line.starts_with("OPTIONS ")
                                {
                                    break;
                                }
                                let content_length = headers.lines().find_map(|line| {
                                    let (name, value) = line.split_once(':')?;
                                    if name.eq_ignore_ascii_case("content-length") { value.trim().parse::<usize>().ok() } else { None }
                                }).unwrap_or(0);
                                if content_length > MAX_BODY { break; }
                                let body_start = split + 4;
                                if used >= body_start + content_length { break; }
                            }
                        }
                        Err(_) => return,
                    }
                }

                let request = String::from_utf8_lossy(&buffer[..used]);
                let Some((headers, body)) = request.split_once("\r\n\r\n") else {
                    respond(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"Malformed HTTP request"}"#, None).await;
                    return;
                };
                let origin = trusted_request_origin(headers);
                let request_line = headers.lines().next().unwrap_or("");
                if request_line.starts_with("GET /health ") {
                    // Health is non-sensitive. Allow extension pages and browsers that
                    // omit Origin on a simple loopback GET to verify the bridge.
                    respond(
                        &mut stream,
                        "200 OK",
                        r#"{"ok":true,"service":"VANTA Browser Bridge"}"#,
                        Some(origin.unwrap_or("*")),
                    ).await;
                    return;
                }
                if request_line.starts_with("OPTIONS ") {
                    if let Some(origin) = origin {
                        respond(&mut stream, "204 No Content", "", Some(origin)).await;
                    } else {
                        respond(&mut stream, "403 Forbidden", r#"{"ok":false,"error":"Extension origin required"}"#, None).await;
                    }
                    return;
                }
                if !request_line.starts_with("POST /download ") || origin.is_none() {
                    respond(&mut stream, "403 Forbidden", r#"{"ok":false,"error":"Only browser extension requests are accepted"}"#, None).await;
                    return;
                }
                let content_length = headers.lines().find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    if name.eq_ignore_ascii_case("content-length") { value.trim().parse::<usize>().ok() } else { None }
                }).unwrap_or(0);
                if content_length == 0 || content_length > MAX_BODY || body.as_bytes().len() < content_length {
                    respond(&mut stream, "413 Payload Too Large", r#"{"ok":false,"error":"Invalid request size"}"#, origin).await;
                    return;
                }
                let body_bytes = &body.as_bytes()[..content_length];
                let body_text = match std::str::from_utf8(body_bytes) {
                    Ok(value) => value,
                    Err(_) => {
                        respond(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"Request body must be UTF-8"}"#, origin).await;
                        return;
                    }
                };
                let payload: BrowserDownloadRequest = match serde_json::from_str(body_text) {
                    Ok(payload) => payload,
                    Err(_) => {
                        respond(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"Invalid JSON payload"}"#, origin).await;
                        return;
                    }
                };
                let single_url_valid = payload.url.as_deref().is_some_and(valid_media_url);
                let batch_urls_valid = payload.urls.as_ref().is_some_and(|urls| {
                    !urls.is_empty() && urls.len() <= 30 && urls.iter().all(|url| valid_media_url(url))
                });
                if (payload.url.is_some() && payload.urls.is_some())
                    || (!single_url_valid && !batch_urls_valid)
                {
                    respond(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"Provide one valid HTTP(S) URL or a batch of up to 30 valid HTTP(S) URLs"}"#, origin).await;
                    return;
                }
                if let (Some(cookie_text), Some(url)) = (payload.cookies.as_deref(), payload.url.as_deref()) {
                    let validation = crate::cookies::validate_netscape_cookies(cookie_text);
                    if cookie_text.len() > 96 * 1024 || !validation.valid || !cookies_belong_to_url(cookie_text, url) {
                        respond(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"Cookies are invalid or do not belong to this link"}"#, origin).await;
                        return;
                    }
                } else if payload.cookies.is_some() {
                    respond(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"Cookies can only be sent with one link at a time"}"#, origin).await;
                    return;
                }
                let accepted = payload.urls.as_ref().map(Vec::len).unwrap_or(1);
                match app.emit("browser-download-request", payload) {
                    Ok(()) => {
                        let body = format!(r#"{{"ok":true,"accepted":{}}}"#, accepted);
                        respond(&mut stream, "200 OK", &body, origin).await;
                    }
                    Err(_) => respond(&mut stream, "503 Service Unavailable", r#"{"ok":false,"error":"VANTA could not receive the request"}"#, origin).await,
                }
            });
        }
    });
}


#[cfg(test)]
mod tests {
    use super::valid_media_url;

    #[test]
    fn accepts_only_well_formed_http_media_urls() {
        assert!(valid_media_url("https://example.com/video.mp4"));
        assert!(valid_media_url("http://127.0.0.1:8080/media?id=1"));
        assert!(!valid_media_url("javascript:alert(1)"));
        assert!(!valid_media_url("file:///C:/video.mp4"));
        assert!(!valid_media_url("https://"));
        assert!(!valid_media_url("https://.example.com/video"));
        assert!(!valid_media_url("https://example.com/video\nmalicious"));
    }
}

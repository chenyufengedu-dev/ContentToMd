//! 直接上传原始数据的请求。HTTP 插件会把请求正文转成一长串数字再传给后台，
//! 十分钟的声音要多占一两 GB 内存，所以带文件的请求走这里。
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{async_runtime, ipc, Manager, Resource, ResourceId, Webview};
use tauri_plugin_http::reqwest::{self, header::HeaderMap, Url};

const USER_AGENT: &str = concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION"));

enum Stage {
    Waiting,
    Sending(Box<dyn Fn() + Send>),
    Cancelled,
}

/// 先登记再发送：取消早于数据送达时，请求不会再发出去
struct Upload {
    url: Url,
    headers: HeaderMap,
    stage: Mutex<Stage>,
}

impl Upload {
    fn stage(&self) -> MutexGuard<'_, Stage> {
        // 持锁期间只替换状态，即使有线程中途崩溃，里面的值仍然可用
        self.stage
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 发送正文并等到完整回复。取消时返回错误
    async fn send(&self, client: reqwest::Client, body: Vec<u8>) -> Result<Reply, String> {
        let task = {
            let mut stage = self.stage();
            if !matches!(*stage, Stage::Waiting) {
                return Err("请求已取消。".into());
            }
            let request = client
                .post(self.url.clone())
                .headers(self.headers.clone())
                .body(body);
            let task = async_runtime::spawn(async move {
                let response = request.send().await?;
                let status = response.status().as_u16();
                let content_type = response
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                let body = response.text().await?;
                Ok::<_, reqwest::Error>(Reply {
                    status,
                    content_type,
                    body,
                })
            });
            let handle = task.inner().abort_handle();
            *stage = Stage::Sending(Box::new(move || handle.abort()));
            task
        };
        task.await
            .map_err(|_| "请求已取消。".to_string())?
            .map_err(|error| error.to_string())
    }
}

impl Resource for Upload {
    fn close(self: Arc<Self>) {
        if let Stage::Sending(abort) = std::mem::replace(&mut *self.stage(), Stage::Cancelled) {
            abort();
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    status: u16,
    content_type: Option<String>,
    body: String,
}

fn prepare(url: &str, headers: Vec<(String, String)>) -> Result<Upload, String> {
    let url = Url::parse(url).map_err(|_| "接口地址无效。")?;
    // 密钥和内容不能明文传输
    if url.scheme() != "https" {
        return Err("接口地址须以 https:// 开头。".into());
    }
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        let name =
            reqwest::header::HeaderName::from_bytes(name.as_bytes()).map_err(|_| "请求头无效。")?;
        let value = reqwest::header::HeaderValue::from_str(&value).map_err(|_| "请求头无效。")?;
        map.append(name, value);
    }
    Ok(Upload {
        url,
        headers: map,
        stage: Mutex::new(Stage::Waiting),
    })
}

#[tauri::command]
pub fn open_upload(
    webview: Webview,
    url: String,
    headers: Vec<(String, String)>,
) -> Result<ResourceId, String> {
    Ok(webview.resources_table().add(prepare(&url, headers)?))
}

#[tauri::command]
pub async fn send_upload(webview: Webview, request: ipc::Request<'_>) -> Result<Reply, String> {
    let rid: ResourceId = request
        .headers()
        .get("upload")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or("请求编号无效。")?;
    let ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("无法读取要上传的数据。".into());
    };
    let upload = webview
        .resources_table()
        .get::<Upload>(rid)
        .map_err(|_| "请求已取消。")?;
    upload.send(client()?, body.clone()).await
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        // 重定向也不能把声音转交给另一台服务器。
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .build()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        time::Duration,
    };

    fn upload_to(address: std::net::SocketAddr) -> Arc<Upload> {
        let mut upload = prepare(
            "https://example.com/v1/audio",
            vec![("Authorization".into(), "Bearer test".into())],
        )
        .unwrap();
        // 本机假服务没有证书，只在测试里换成明文地址
        upload.url = Url::parse(&format!("http://{address}/v1/audio")).unwrap();
        Arc::new(upload)
    }

    #[test]
    fn plain_http_addresses_are_refused() {
        assert!(prepare("http://example.com/v1", vec![]).is_err());
        assert!(prepare("https://example.com/v1", vec![]).is_ok());
    }

    #[test]
    fn the_real_client_never_connects_over_plain_http() {
        // 跳转到明文地址时由同一个客户端拦下，这里直接让它连明文地址
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let upload = upload_to(server.local_addr().unwrap());
        let (connected, connections) = std::sync::mpsc::channel();
        // 一连上就断开并记下来，保护失效时测试才会马上失败，不会一直等回复
        std::thread::spawn(move || {
            for connection in server.incoming() {
                drop(connection);
                let _ = connected.send(());
            }
        });
        assert!(async_runtime::block_on(upload.send(client().unwrap(), vec![1])).is_err());
        assert!(connections
            .recv_timeout(Duration::from_millis(200))
            .is_err());
    }

    #[test]
    fn bytes_headers_status_and_reply_pass_through_unchanged() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let upload = upload_to(server.local_addr().unwrap());
        let body: Vec<u8> = (0..=255).cycle().take(100_000).collect();
        let expected = body.clone();
        let handler = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut received = Vec::new();
            let mut buffer = [0; 8192];
            let head = loop {
                let n = stream.read(&mut buffer).unwrap();
                received.extend_from_slice(&buffer[..n]);
                if let Some(at) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                    break at + 4;
                }
            };
            while received.len() < head + expected.len() {
                let n = stream.read(&mut buffer).unwrap();
                received.extend_from_slice(&buffer[..n]);
            }
            assert_eq!(received[head..], expected);
            let reply = "{\"message\":\"余额不足\"}";
            write!(
                stream,
                "HTTP/1.1 402 Payment Required\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
            String::from_utf8_lossy(&received[..head]).to_lowercase()
        });
        let reply = async_runtime::block_on(upload.send(reqwest::Client::new(), body)).unwrap();
        assert_eq!(reply.status, 402);
        assert_eq!(reply.content_type.as_deref(), Some("application/json"));
        assert_eq!(reply.body, "{\"message\":\"余额不足\"}");
        assert!(handler
            .join()
            .unwrap()
            .contains("authorization: bearer test"));
    }

    #[test]
    fn cancelling_before_sending_never_contacts_the_service() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        server.set_nonblocking(true).unwrap();
        let upload = upload_to(server.local_addr().unwrap());
        upload.clone().close();
        let result = async_runtime::block_on(upload.send(reqwest::Client::new(), vec![1]));
        assert!(result.is_err());
        assert!(server.accept().is_err());
    }

    #[test]
    fn cancelling_while_waiting_ends_the_request() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let upload = upload_to(server.local_addr().unwrap());
        let closing = upload.clone();
        let handler = std::thread::spawn(move || {
            // 接受连接但不回复，这时取消
            let connection = server.accept().unwrap();
            closing.close();
            std::thread::sleep(Duration::from_millis(50));
            drop(connection);
        });
        let started = std::time::Instant::now();
        let result = async_runtime::block_on(upload.send(reqwest::Client::new(), vec![1]));
        assert_eq!(result.err().as_deref(), Some("请求已取消。"));
        assert!(started.elapsed() < Duration::from_secs(5));
        handler.join().unwrap();
    }
}

// 保留更新插件的检查、下载校验与安装流程。下载期间给窗口一个可取消的任务，
// 安装时只接收已下载的资源编号，安装包始终和检查时的版本绑定。
use std::{sync::Arc, time::Duration};
use tauri::{async_runtime, ipc::Channel, Manager, Resource, ResourceId, Webview};
use tauri_plugin_updater::Update;

struct Cancel(Box<dyn Fn() + Send + Sync>);
impl Resource for Cancel {
    fn close(self: Arc<Self>) {
        (self.0)();
    }
}

fn cancellation<T>(task: &async_runtime::JoinHandle<T>) -> Cancel {
    let handle = task.inner().abort_handle();
    Cancel(Box::new(move || handle.abort()))
}

// 插件的时限从连接算到安装包下完。约 11 MB 的安装包需要约每秒 95 KB，
// 更慢时提示失败并保留手动下载入口；等待期间用户可随时取消。
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(2 * 60);

struct Package {
    update: Arc<Update>,
    bytes: Vec<u8>,
}
impl Resource for Package {}

#[derive(serde::Serialize)]
#[serde(tag = "event")]
pub enum Transfer {
    Pending { rid: ResourceId },
    Chunk { size: usize, total: Option<u64> },
}

#[tauri::command]
pub async fn download_update(
    webview: Webview,
    rid: ResourceId,
    progress: Channel<Transfer>,
) -> Result<ResourceId, String> {
    let update = webview
        .resources_table()
        .get::<Update>(rid)
        .map_err(|e| e.to_string())?;
    let mut request = (*update).clone();
    request.timeout = Some(DOWNLOAD_TIMEOUT);
    let chunks = progress.clone();
    let task = async_runtime::spawn(async move {
        request
            .download(
                |size, total| {
                    let _ = chunks.send(Transfer::Chunk { size, total });
                },
                || {},
            )
            .await
    });
    let pending = webview.resources_table().add(cancellation(&task));
    if progress.send(Transfer::Pending { rid: pending }).is_err() {
        task.abort();
    }
    let result = task.await;
    let mut resources = webview.resources_table();
    let _ = resources.close(pending);
    let bytes = result
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(resources.add(Package { update, bytes }))
}

#[tauri::command]
pub async fn install_update(webview: Webview, rid: ResourceId) -> Result<(), String> {
    let package = webview
        .resources_table()
        .get::<Package>(rid)
        .map_err(|e| e.to_string())?;
    package
        .update
        .install(&package.bytes)
        .map_err(|e| e.to_string())?;
    let _ = webview.resources_table().close(rid);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_transfer_cancels_the_waiting_task() {
        let task = async_runtime::spawn(std::future::pending::<()>());
        Arc::new(cancellation(&task)).close();
        assert!(async_runtime::block_on(task).is_err());
    }
}

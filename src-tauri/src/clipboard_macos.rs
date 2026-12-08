use crate::ClipboardText;
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{NSPasteboard, NSPasteboardItem, NSPasteboardWriting};
use objc2_foundation::{NSArray, NSString};

// AppKit 的文本与 HTML 类型标识，分别对应 NSPasteboardTypeString 和 NSPasteboardTypeHTML。
const TEXT_TYPE: &str = "public.utf8-plain-text";
const HTML_TYPE: &str = "public.html";

#[tauri::command]
pub fn read_clipboard(include_html: bool) -> Result<ClipboardText, String> {
    Ok(read_from(&NSPasteboard::generalPasteboard(), include_html))
}

fn read_from(board: &NSPasteboard, include_html: bool) -> ClipboardText {
    let text = board
        .stringForType(&NSString::from_str(TEXT_TYPE))
        .map(|value| value.to_string())
        .unwrap_or_default();
    let html = if include_html {
        board
            .stringForType(&NSString::from_str(HTML_TYPE))
            .map(|value| value.to_string())
    } else {
        None
    };
    ClipboardText { text, html }
}

#[tauri::command]
pub fn write_clipboard(text: String, html: Option<String>) -> Result<(), String> {
    write_to(&NSPasteboard::generalPasteboard(), &text, html.as_deref())
}

fn write_to(board: &NSPasteboard, text: &str, html: Option<&str>) -> Result<(), String> {
    let item = NSPasteboardItem::new();
    if !item.setString_forType(&NSString::from_str(text), &NSString::from_str(TEXT_TYPE)) {
        return Err("无法复制文字，请重试。".into());
    }
    if let Some(html) = html {
        if !item.setString_forType(&NSString::from_str(html), &NSString::from_str(HTML_TYPE)) {
            return Err("无法复制文字格式，请重试。".into());
        }
    }

    // 纯文字和 HTML 是同一条内容的两种格式，先全部准备好再替换剪贴板。
    let objects =
        NSArray::from_slice(&[ProtocolObject::<dyn NSPasteboardWriting>::from_ref(&*item)]);
    board.clearContents();
    if !board.writeObjects(&objects) {
        return Err("无法复制文字，请重试。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rich_text_round_trip_can_read_plain_text_only() {
        let board = NSPasteboard::pasteboardWithUniqueName();
        let text = "剪贴板";
        let html = "<strong>剪贴板</strong>";
        write_to(&board, text, Some(html)).unwrap();
        let rich = read_from(&board, true);
        assert_eq!(rich.text, text);
        assert_eq!(rich.html.as_deref(), Some(html));
        let plain = read_from(&board, false);
        assert_eq!(plain.text, text);
        assert_eq!(plain.html, None);

        write_to(&board, "新文字", None).unwrap();
        let replaced = read_from(&board, true);
        assert_eq!(replaced.text, "新文字");
        assert_eq!(replaced.html, None);
    }
}

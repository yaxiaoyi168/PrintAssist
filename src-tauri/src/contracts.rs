use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CapabilitySupport {
    Supported,
    Unsupported,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CapabilitySource {
    Driver,
    System,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrinterOperationalState {
    Ready,
    Offline,
    Error,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterCapability {
    pub support: CapabilitySupport,
    pub source: CapabilitySource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// 驱动报告的一个进纸盒。
///
/// `code` 是 DEVMODE `dmDefaultSource` 使用的 DMBIN 编号，
/// `name` 是驱动返回的本地化名称，两者按顺序一一对应。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperSource {
    pub code: u16,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemPrinter {
    pub name: String,
    pub port_name: Option<String>,
    pub is_default: bool,
    pub state: PrinterOperationalState,
    pub status_code: u32,
    pub color: PrinterCapability,
    pub duplex: PrinterCapability,
    /// 驱动报告的进纸盒列表；驱动不上报时为空。
    pub paper_sources: Vec<PaperSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn default_page_scale_mode() -> String {
    "fit".to_string()
}

fn default_excel_option() -> String {
    "original".to_string()
}

fn default_ppt_layout() -> String {
    "slides".to_string()
}

fn default_print_mode() -> String {
    "batch".to_string()
}

fn default_queue_sets() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPrintSettingsPayload {
    pub printer_name: String,
    pub color_mode: String,
    pub sides_mode: String,
    pub flip_mode: String,
    pub copies: u32,
    pub page_range_mode: String,
    pub page_range_expression: String,
    /// 选中的纸盒编号（DMBIN）；None 表示不干预，沿用驱动默认。
    pub paper_source: Option<u16>,
    /// 纸张缩放模式：`fit`（默认）/ `actual` / `shrink`。
    #[serde(default = "default_page_scale_mode")]
    pub page_scale_mode: String,
    /// Excel 源文档缩放：`original`（默认）/ `fitSheet` / `fitAllColumns` / `fitAllRows`。
    #[serde(default = "default_excel_option")]
    pub excel_scale_mode: String,
    /// Excel 源文档方向：`original`（默认）/ `landscape` / `portrait`。
    #[serde(default = "default_excel_option")]
    pub excel_orientation: String,
    /// PowerPoint 讲义版面：`slides`（默认，每页 1 张）/ `twoPerPage`（每页 2 张）。
    #[serde(default = "default_ppt_layout")]
    pub ppt_layout: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintQueueItemPayload {
    pub queue_item_id: String,
    pub path: String,
    pub file_name: String,
    pub settings: ResolvedPrintSettingsPayload,
    pub allow_association_fallback: bool,
    /// 加密 PDF 的打开密码（仅随本次请求在内存中传递，不落盘）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

/// 队列打印模式下的重试目标：指定某项队列文件在某一套中执行一次。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintTarget {
    pub queue_item_id: String,
    pub set_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchRequest {
    pub items: Vec<PrintQueueItemPayload>,
    /// 打印模式：`batch`（批量打印，默认）/ `queue`（队列打印，整套循环）。
    #[serde(default = "default_print_mode")]
    pub print_mode: String,
    /// 队列套数（仅 `queue` 模式生效），1..=999，默认 1。
    #[serde(default = "default_queue_sets")]
    pub queue_sets: u32,
    /// 队列模式下可选的精准重试目标列表；None 表示完整打印所有套。
    #[serde(default)]
    pub targets: Option<Vec<PrintTarget>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchResultItem {
    pub queue_item_id: String,
    pub path: String,
    pub file_name: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// 队列打印模式下的套号（1 起计）；批量打印为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_index: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchResult {
    pub succeeded: u32,
    pub failed: u32,
    pub skipped: u32,
    pub results: Vec<PrintBatchResultItem>,
}

/// Progress notification emitted while a batch runs.
///
/// `kind` is one of `started`, `finished`, `timed_out`, `paused`, `resumed`
/// or `cancelled`. The batch result stays the single source of terminal truth;
/// this channel only feeds live per-item UI state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchProgressEvent {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_total: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_size: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub use_system_proxy: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_proxy_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_contract_using_frontend_field_names() {
        let printer = SystemPrinter {
            name: "Office Printer".to_string(),
            port_name: Some("USB001".to_string()),
            is_default: true,
            state: PrinterOperationalState::Ready,
            status_code: 0,
            color: PrinterCapability {
                support: CapabilitySupport::Supported,
                source: CapabilitySource::Driver,
                detail: None,
            },
            duplex: PrinterCapability {
                support: CapabilitySupport::Unknown,
                source: CapabilitySource::Unavailable,
                detail: Some("driver query failed".to_string()),
            },
            paper_sources: Vec::new(),
            error: None,
        };

        let value = serde_json::to_value(printer).expect("contract should serialize");

        assert_eq!(value["portName"], "USB001");
        assert_eq!(value["isDefault"], true);
        assert_eq!(value["color"]["support"], "supported");
        assert_eq!(value["duplex"]["support"], "unknown");
        assert_eq!(value["paperSources"], serde_json::json!([]));
        assert!(value.get("error").is_none());
    }

    #[test]
    fn deserializes_legacy_print_settings_payload_with_default_scaling_fields() {
        let legacy_json = serde_json::json!({
            "printerName": "Office Printer",
            "colorMode": "monochrome",
            "sidesMode": "simplex",
            "flipMode": "longEdge",
            "copies": 1,
            "pageRangeMode": "all",
            "pageRangeExpression": "",
            "paperSource": null
        });

        let payload: ResolvedPrintSettingsPayload =
            serde_json::from_value(legacy_json).expect("legacy payload should deserialize");

        assert_eq!(payload.page_scale_mode, "fit");
        assert_eq!(payload.excel_scale_mode, "original");
        assert_eq!(payload.excel_orientation, "original");
        assert_eq!(payload.ppt_layout, "slides");

        let serialized = serde_json::to_value(&payload).expect("payload should serialize");
        assert_eq!(serialized["pageScaleMode"], "fit");
        assert_eq!(serialized["excelScaleMode"], "original");
        assert_eq!(serialized["excelOrientation"], "original");
        assert_eq!(serialized["pptLayout"], "slides");
    }

    #[test]
    fn roundtrips_two_per_page_ppt_layout() {
        let legacy_json = serde_json::json!({
            "printerName": "Office Printer",
            "colorMode": "monochrome",
            "sidesMode": "simplex",
            "flipMode": "longEdge",
            "copies": 1,
            "pageRangeMode": "all",
            "pageRangeExpression": "",
            "paperSource": null,
            "pptLayout": "twoPerPage"
        });

        let payload: ResolvedPrintSettingsPayload =
            serde_json::from_value(legacy_json).expect("payload should deserialize");
        assert_eq!(payload.ppt_layout, "twoPerPage");

        let serialized = serde_json::to_value(&payload).expect("payload should serialize");
        assert_eq!(serialized["pptLayout"], "twoPerPage");
    }

    fn legacy_item_json() -> serde_json::Value {
        serde_json::json!({
            "queueItemId": "q1",
            "path": "C:\\docs\\a.pdf",
            "fileName": "a.pdf",
            "settings": {
                "printerName": "Office Printer",
                "colorMode": "monochrome",
                "sidesMode": "simplex",
                "flipMode": "longEdge",
                "copies": 1,
                "pageRangeMode": "all",
                "pageRangeExpression": "",
                "paperSource": null
            },
            "allowAssociationFallback": true
        })
    }

    #[test]
    fn deserializes_legacy_batch_request_with_defaults() {
        let legacy = serde_json::json!({ "items": [legacy_item_json()] });
        let request: PrintBatchRequest =
            serde_json::from_value(legacy).expect("legacy request should deserialize");
        assert_eq!(request.print_mode, "batch");
        assert_eq!(request.queue_sets, 1);
        assert_eq!(request.targets, None);

        let serialized = serde_json::to_value(&request).expect("request should serialize");
        assert_eq!(serialized["printMode"], "batch");
        assert_eq!(serialized["queueSets"], 1);
        assert!(serialized["targets"].is_null());
    }

    #[test]
    fn deserializes_queue_batch_request_with_targets() {
        let value = serde_json::json!({
            "items": [legacy_item_json()],
            "printMode": "queue",
            "queueSets": 3,
            "targets": [{ "queueItemId": "q1", "setIndex": 2 }]
        });
        let request: PrintBatchRequest =
            serde_json::from_value(value).expect("queue request should deserialize");
        assert_eq!(request.print_mode, "queue");
        assert_eq!(request.queue_sets, 3);
        assert_eq!(
            request.targets,
            Some(vec![PrintTarget {
                queue_item_id: "q1".to_string(),
                set_index: 2,
            }])
        );
        let serialized = serde_json::to_value(&request).expect("request should serialize");
        assert_eq!(serialized["targets"][0]["queueItemId"], "q1");
        assert_eq!(serialized["targets"][0]["setIndex"], 2);
    }

    #[test]
    fn result_and_progress_events_omit_set_fields_when_none() {
        let item = PrintBatchResultItem {
            queue_item_id: "q1".to_string(),
            path: "C:\\docs\\a.pdf".to_string(),
            file_name: "a.pdf".to_string(),
            status: "succeeded".to_string(),
            message: None,
            set_index: None,
        };
        let value = serde_json::to_value(&item).expect("item should serialize");
        assert!(value.get("setIndex").is_none());

        let item_with_set = PrintBatchResultItem {
            set_index: Some(2),
            ..item
        };
        let value = serde_json::to_value(&item_with_set).expect("item should serialize");
        assert_eq!(value["setIndex"], 2);

        let event = PrintBatchProgressEvent {
            kind: "started".to_string(),
            queue_item_id: Some("q1".to_string()),
            status: None,
            message: None,
            completed: Some(0),
            total: Some(3),
            timeout_secs: None,
            set_index: Some(2),
            set_total: Some(3),
        };
        let value = serde_json::to_value(&event).expect("event should serialize");
        assert_eq!(value["setIndex"], 2);
        assert_eq!(value["setTotal"], 3);

        let legacy_event: PrintBatchProgressEvent = serde_json::from_value(serde_json::json!({
            "kind": "paused"
        }))
        .expect("legacy event should deserialize");
        assert_eq!(legacy_event.set_index, None);
        assert_eq!(legacy_event.set_total, None);
    }
}

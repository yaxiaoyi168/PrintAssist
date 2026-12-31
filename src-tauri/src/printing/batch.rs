//! Batch print scheduler.
//!
//! The old path ran every item inside one blocking call, so a single stuck
//! Office COM `PrintOut` froze the whole queue with no progress and no way out.
//! This module separates *scheduling* from *executing one item*:
//!
//! - one item at a time, each on its own thread, collected with a timeout;
//! - a stuck item is reported and the batch pauses instead of hanging;
//! - the caller can pause, resume and cancel between items.
//!
//! A blocked COM call cannot be killed, so a timed-out worker thread is left to
//! finish on its own. The UI is the part that must stay responsive.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::contracts::{
    PrintBatchResult, PrintBatchResultItem, PrintQueueItemPayload, PrintTarget,
};

/// How long one item may run before it counts as unresponsive.
pub const DEFAULT_ITEM_TIMEOUT: Duration = Duration::from_secs(180);

/// 队列打印模式的最大套数。
pub const MAX_QUEUE_SETS: u32 = 999;

/// 打印模式。
pub const PRINT_MODE_BATCH: &str = "batch";
pub const PRINT_MODE_QUEUE: &str = "queue";

/// How often a waiting scheduler re-checks the pause/cancel flags.
const POLL_INTERVAL: Duration = Duration::from_millis(100);

/// Shared pause/cancel state for the batch currently running.
#[derive(Debug, Default)]
pub struct BatchControl {
    cancelled: AtomicBool,
    paused: AtomicBool,
}

impl BatchControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }

    pub fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }
}

/// Progress notifications. The command layer forwards them to the UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BatchEvent {
    Started {
        queue_item_id: String,
        completed: usize,
        total: usize,
        set_index: Option<u32>,
        set_total: Option<u32>,
    },
    Finished {
        queue_item_id: String,
        status: String,
        message: Option<String>,
        completed: usize,
        total: usize,
        set_index: Option<u32>,
        set_total: Option<u32>,
    },
    TimedOut {
        queue_item_id: String,
        timeout_secs: u64,
        set_index: Option<u32>,
        set_total: Option<u32>,
    },
    Paused,
    Resumed,
    Cancelled,
}

/// 执行计划中的一个打印单元：某个队列项在某套中执行一次。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecutionUnit {
    pub item: PrintQueueItemPayload,
    pub set_index: Option<u32>,
    pub set_total: Option<u32>,
}

/// 校验参数后展开得到的确定性的打印计划。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchPlan {
    pub print_mode: String,
    pub queue_sets: u32,
    pub set_total: Option<u32>,
    pub units: Vec<ExecutionUnit>,
}

/// 校验打印模式 / 队列套数 / 重试目标，并展开为按执行顺序排列的打印单元。
///
/// - `batch`：每个 item 恰好执行一次，`set_index` 为 None；`queue_sets` 必须为 1，`targets` 必须为 None。
/// - `queue` 且 `targets` 为 None：按套 1..=queue_sets 外层循环、items 原始顺序内层循环。
/// - `queue` 且 `targets` 为 Some：只执行 targets 指定的 (queueItemId, setIndex)，去重后按
///   setIndex 升序、同套内按 items 原始顺序排列。
pub fn build_batch_plan(
    items: &[PrintQueueItemPayload],
    print_mode: &str,
    queue_sets: u32,
    targets: Option<&[PrintTarget]>,
) -> Result<BatchPlan, String> {
    let mode = print_mode.trim();
    if mode != PRINT_MODE_BATCH && mode != PRINT_MODE_QUEUE {
        return Err(format!(
            "printMode 不支持取值「{print_mode}」，可选值：{PRINT_MODE_BATCH} / {PRINT_MODE_QUEUE}"
        ));
    }
    if !(1..=MAX_QUEUE_SETS).contains(&queue_sets) {
        return Err(format!(
            "queueSets 超出范围：允许 1–{MAX_QUEUE_SETS}，收到 {queue_sets}"
        ));
    }

    if mode == PRINT_MODE_BATCH {
        if queue_sets != 1 {
            return Err(format!(
                "批量打印模式下 queueSets 必须为 1（队列套数仅在队列打印模式生效），收到 {queue_sets}"
            ));
        }
        if targets.is_some() {
            return Err("批量打印模式下不支持 targets（targets 仅在队列打印模式生效）".to_string());
        }
        let units = items
            .iter()
            .map(|item| ExecutionUnit {
                item: item.clone(),
                set_index: None,
                set_total: None,
            })
            .collect();
        return Ok(BatchPlan {
            print_mode: PRINT_MODE_BATCH.to_string(),
            queue_sets: 1,
            set_total: None,
            units,
        });
    }

    let set_total = Some(queue_sets);
    let units = match targets {
        None => {
            let mut units = Vec::with_capacity(items.len() * queue_sets as usize);
            for set in 1..=queue_sets {
                for item in items {
                    units.push(ExecutionUnit {
                        item: item.clone(),
                        set_index: Some(set),
                        set_total,
                    });
                }
            }
            units
        }
        Some(targets) => {
            if targets.is_empty() {
                return Err("队列打印模式下 targets 不能为空".to_string());
            }
            let mut wanted: HashSet<(String, u32)> = HashSet::with_capacity(targets.len());
            for target in targets {
                if !items
                    .iter()
                    .any(|item| item.queue_item_id == target.queue_item_id)
                {
                    return Err(format!(
                        "targets 中引用了不存在的队列项「{}」",
                        target.queue_item_id
                    ));
                }
                if target.set_index < 1 || target.set_index > queue_sets {
                    return Err(format!(
                        "targets 中队列项「{}」的 setIndex={} 超出范围：允许 1–{queue_sets}",
                        target.queue_item_id, target.set_index
                    ));
                }
                wanted.insert((target.queue_item_id.clone(), target.set_index));
            }
            let mut units = Vec::with_capacity(wanted.len());
            for set in 1..=queue_sets {
                for item in items {
                    if wanted.contains(&(item.queue_item_id.clone(), set)) {
                        units.push(ExecutionUnit {
                            item: item.clone(),
                            set_index: Some(set),
                            set_total,
                        });
                    }
                }
            }
            units
        }
    };

    Ok(BatchPlan {
        print_mode: PRINT_MODE_QUEUE.to_string(),
        queue_sets,
        set_total,
        units,
    })
}

enum ItemOutcome {
    Done(Result<(), String>),
    TimedOut,
    Cancelled,
}

/// Run every item in order with a per-item timeout, pausing the batch when one
/// item stops responding.
///
/// `execute` is injected so tests can drive the scheduler without a printer.
/// 保留旧签名：等价于批量打印模式、每个 item 执行一次。
pub fn drive_batch<F>(
    items: Vec<PrintQueueItemPayload>,
    control: Arc<BatchControl>,
    timeout: Duration,
    execute: F,
    on_event: impl FnMut(BatchEvent),
) -> PrintBatchResult
where
    F: Fn(PrintQueueItemPayload) -> Result<(), String> + Send + Sync + 'static,
{
    let plan =
        build_batch_plan(&items, PRINT_MODE_BATCH, 1, None).expect("批量打印默认计划展开不应失败");
    drive_plan(plan, control, timeout, execute, on_event)
}

/// 按已展开的打印计划逐单元执行。单元失败不中断后续单元；超时自动暂停并发出 TimedOut。
pub fn drive_plan<F>(
    plan: BatchPlan,
    control: Arc<BatchControl>,
    timeout: Duration,
    execute: F,
    mut on_event: impl FnMut(BatchEvent),
) -> PrintBatchResult
where
    F: Fn(PrintQueueItemPayload) -> Result<(), String> + Send + Sync + 'static,
{
    let units = plan.units;
    let total = units.len();
    let execute = Arc::new(execute);
    let mut results: Vec<PrintBatchResultItem> = Vec::with_capacity(total);
    let mut succeeded = 0_u32;
    let mut failed = 0_u32;
    let mut skipped = 0_u32;

    for unit in units {
        let item = unit.item;
        let set_index = unit.set_index;
        let set_total = unit.set_total;
        if !wait_until_runnable(&control, &mut on_event) {
            // Cancelled while waiting.
            skipped += 1;
            results.push(batch_result_item(
                &item,
                set_index,
                "skipped",
                Some("已取消".to_string()),
            ));
            continue;
        }

        let completed_before = results.len();
        on_event(BatchEvent::Started {
            queue_item_id: item.queue_item_id.clone(),
            completed: completed_before,
            total,
            set_index,
            set_total,
        });

        let outcome = run_one(&item, &control, timeout, &execute);
        let (status, message) = match outcome {
            ItemOutcome::Done(Ok(())) => ("succeeded", None),
            ItemOutcome::Done(Err(error)) => ("failed", Some(error)),
            ItemOutcome::TimedOut => {
                control.pause();
                on_event(BatchEvent::Paused);
                on_event(BatchEvent::TimedOut {
                    queue_item_id: item.queue_item_id.clone(),
                    timeout_secs: timeout.as_secs(),
                    set_index,
                    set_total,
                });
                (
                    "failed",
                    Some(format!(
                        "单份打印超时（{} 秒无响应），已暂停整批；该文件可能仍在后台打印，重试前请先确认结果，避免重复打印",
                        timeout.as_secs()
                    )),
                )
            }
            // 进行中的那份无法中断，只能不再等它；它可能仍然打完。
            ItemOutcome::Cancelled => (
                "skipped",
                Some("已取消（该份可能仍会打印完成）".to_string()),
            ),
        };

        match status {
            "succeeded" => succeeded += 1,
            "skipped" => skipped += 1,
            _ => failed += 1,
        }

        results.push(batch_result_item(&item, set_index, status, message.clone()));
        on_event(BatchEvent::Finished {
            queue_item_id: item.queue_item_id.clone(),
            status: status.to_string(),
            message,
            completed: results.len(),
            total,
            set_index,
            set_total,
        });
    }

    if control.is_cancelled() {
        on_event(BatchEvent::Cancelled);
    }

    PrintBatchResult {
        succeeded,
        failed,
        skipped,
        results,
    }
}

/// Block while the batch is paused. Returns `false` when cancelled.
fn wait_until_runnable(control: &Arc<BatchControl>, on_event: &mut impl FnMut(BatchEvent)) -> bool {
    if control.is_cancelled() {
        return false;
    }
    if !control.is_paused() {
        return true;
    }

    on_event(BatchEvent::Paused);
    while control.is_paused() {
        if control.is_cancelled() {
            return false;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    on_event(BatchEvent::Resumed);
    !control.is_cancelled()
}

/// Execute one item on its own thread so the scheduler can stop waiting.
fn run_one<F>(
    item: &PrintQueueItemPayload,
    control: &Arc<BatchControl>,
    timeout: Duration,
    execute: &Arc<F>,
) -> ItemOutcome
where
    F: Fn(PrintQueueItemPayload) -> Result<(), String> + Send + Sync + 'static,
{
    let (sender, receiver) = mpsc::channel();
    let item_for_thread = item.clone();
    let execute_for_thread = Arc::clone(execute);
    // A stuck call cannot be interrupted; the thread finishes on its own and
    // its result is dropped because the receiver is gone.
    std::thread::spawn(move || {
        let _ = sender.send(execute_for_thread(item_for_thread));
    });

    let deadline = Instant::now() + timeout;
    loop {
        if control.is_cancelled() {
            return ItemOutcome::Cancelled;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return ItemOutcome::TimedOut;
        }
        match receiver.recv_timeout(remaining.min(POLL_INTERVAL)) {
            Ok(result) => return ItemOutcome::Done(result),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                return ItemOutcome::Done(Err("打印线程异常终止".to_string()))
            }
        }
    }
}

fn batch_result_item(
    item: &PrintQueueItemPayload,
    set_index: Option<u32>,
    status: &str,
    message: Option<String>,
) -> PrintBatchResultItem {
    PrintBatchResultItem {
        queue_item_id: item.queue_item_id.clone(),
        path: item.path.clone(),
        file_name: item.file_name.clone(),
        status: status.to_string(),
        message,
        set_index,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::ResolvedPrintSettingsPayload;

    fn payload(id: &str) -> PrintQueueItemPayload {
        PrintQueueItemPayload {
            queue_item_id: id.to_string(),
            path: format!("C:\\temp\\{id}.pdf"),
            file_name: format!("{id}.pdf"),
            settings: ResolvedPrintSettingsPayload {
                printer_name: "Test Printer".to_string(),
                color_mode: "mono".to_string(),
                sides_mode: "simplex".to_string(),
                flip_mode: "longEdge".to_string(),
                copies: 1,
                page_range_mode: "all".to_string(),
                page_range_expression: String::new(),
                paper_source: None,
                page_scale_mode: "fit".to_string(),
                excel_scale_mode: "original".to_string(),
                excel_orientation: "original".to_string(),
                ppt_layout: "slides".to_string(),
            },
            allow_association_fallback: true,
            password: None,
        }
    }

    fn statuses(result: &PrintBatchResult) -> Vec<String> {
        result
            .results
            .iter()
            .map(|item| item.status.clone())
            .collect()
    }

    #[test]
    fn dispatches_items_sequentially_and_aggregates() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let control = Arc::new(BatchControl::new());
        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            |_item| Ok(()),
            |_event| {},
        );

        assert_eq!(result.succeeded, 3);
        assert_eq!(result.failed, 0);
        assert_eq!(
            statuses(&result),
            vec!["succeeded", "succeeded", "succeeded"]
        );
    }

    #[test]
    fn records_item_failure_without_stopping_the_batch() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let control = Arc::new(BatchControl::new());
        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            |item| {
                if item.queue_item_id == "b" {
                    Err("驱动拒绝".to_string())
                } else {
                    Ok(())
                }
            },
            |_event| {},
        );

        assert_eq!(result.succeeded, 2);
        assert_eq!(result.failed, 1);
        assert_eq!(result.results[1].message.as_deref(), Some("驱动拒绝"));
    }

    #[test]
    fn times_out_single_item_and_pauses_batch() {
        let items = vec![payload("slow"), payload("next")];
        let control = Arc::new(BatchControl::new());
        let control_for_helper = Arc::clone(&control);
        let mut events = Vec::new();

        // The stuck item never returns; the helper resumes and cancels so the
        // paused batch can finish, mirroring a user pressing "停止打印".
        let helper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            assert!(
                control_for_helper.is_paused(),
                "timeout must pause the batch"
            );
            control_for_helper.cancel();
        });

        let result = drive_batch(
            items,
            Arc::clone(&control),
            Duration::from_millis(150),
            |item| {
                if item.queue_item_id == "slow" {
                    std::thread::sleep(Duration::from_secs(3));
                }
                Ok(())
            },
            |event| events.push(event),
        );
        helper.join().expect("helper thread");

        assert_eq!(result.results[0].status, "failed");
        let timeout_message = result.results[0].message.as_deref().unwrap_or_default();
        assert!(timeout_message.contains("超时"));
        // 超时项仍记为 failed，会被「仅重试失败项」选中；文案必须提醒重复打印风险。
        assert!(timeout_message.contains("重复打印"));
        assert_eq!(result.results[1].status, "skipped");
        assert!(events
            .iter()
            .any(|event| matches!(event, BatchEvent::TimedOut { .. })));
    }

    #[test]
    fn cancel_marks_remaining_items_skipped() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let control = Arc::new(BatchControl::new());
        let control_for_exec = Arc::clone(&control);

        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            move |item| {
                // 第一份打完就取消，模拟用户在批次中途按「停止打印」。
                if item.queue_item_id == "a" {
                    control_for_exec.cancel();
                }
                Ok(())
            },
            |_event| {},
        );

        assert_eq!(result.results[0].status, "succeeded");
        assert_eq!(result.results[1].status, "skipped");
        assert_eq!(result.results[2].status, "skipped");
        assert_eq!(result.skipped, 2);
    }

    #[test]
    fn pause_blocks_next_item_until_resume() {
        let items = vec![payload("a"), payload("b")];
        let control = Arc::new(BatchControl::new());
        control.pause();
        let control_for_helper = Arc::clone(&control);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            control_for_helper.resume();
        });

        let started = std::time::Instant::now();
        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            |_item| Ok(()),
            |_event| {},
        );

        assert!(started.elapsed() >= Duration::from_millis(200));
        assert_eq!(result.succeeded, 2);
    }

    fn target(id: &str, set_index: u32) -> PrintTarget {
        PrintTarget {
            queue_item_id: id.to_string(),
            set_index,
        }
    }

    fn set_indexes(result: &PrintBatchResult) -> Vec<Option<u32>> {
        result.results.iter().map(|item| item.set_index).collect()
    }

    #[test]
    fn queue_mode_repeats_all_files_in_set_order() {
        let items = vec![payload("a"), payload("b")];
        let plan = build_batch_plan(&items, "queue", 3, None).expect("queue plan");
        let control = Arc::new(BatchControl::new());
        let mut events = Vec::new();
        let executed = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let executed_for_run = Arc::clone(&executed);

        let result = drive_plan(
            plan,
            control,
            Duration::from_secs(5),
            move |item| {
                executed_for_run
                    .lock()
                    .unwrap()
                    .push(item.queue_item_id.clone());
                Ok(())
            },
            |event| events.push(event),
        );

        assert_eq!(
            *executed.lock().unwrap(),
            vec!["a", "b", "a", "b", "a", "b"]
        );
        assert_eq!(
            set_indexes(&result),
            vec![Some(1), Some(1), Some(2), Some(2), Some(3), Some(3)]
        );
        assert_eq!(result.succeeded, 6);
        assert_eq!(result.failed, 0);
        assert_eq!(result.skipped, 0);

        let started: Vec<(Option<u32>, Option<u32>, usize, usize)> = events
            .iter()
            .filter_map(|event| match event {
                BatchEvent::Started {
                    set_index,
                    set_total,
                    completed,
                    total,
                    ..
                } => Some((*set_index, *set_total, *completed, *total)),
                _ => None,
            })
            .collect();
        assert_eq!(
            started,
            vec![
                (Some(1), Some(3), 0, 6),
                (Some(1), Some(3), 1, 6),
                (Some(2), Some(3), 2, 6),
                (Some(2), Some(3), 3, 6),
                (Some(3), Some(3), 4, 6),
                (Some(3), Some(3), 5, 6),
            ]
        );
        let finished_sets: Vec<(Option<u32>, Option<u32>)> = events
            .iter()
            .filter_map(|event| match event {
                BatchEvent::Finished {
                    set_index,
                    set_total,
                    ..
                } => Some((*set_index, *set_total)),
                _ => None,
            })
            .collect();
        assert_eq!(finished_sets.len(), 6);
        assert!(finished_sets.iter().all(|pair| pair.1 == Some(3)));
    }

    #[test]
    fn queue_mode_continues_after_failure_across_sets() {
        let items = vec![payload("a"), payload("b")];
        let plan = build_batch_plan(&items, "queue", 3, None).expect("queue plan");
        let control = Arc::new(BatchControl::new());
        let executed = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let executed_for_run = Arc::clone(&executed);

        let result = drive_plan(
            plan,
            control,
            Duration::from_secs(5),
            move |item| {
                let id = item.queue_item_id.clone();
                executed_for_run.lock().unwrap().push(id.clone());
                if id == "b" {
                    Err("驱动拒绝".to_string())
                } else {
                    Ok(())
                }
            },
            |_event| {},
        );

        assert_eq!(
            *executed.lock().unwrap(),
            vec!["a", "b", "a", "b", "a", "b"]
        );
        assert_eq!(result.succeeded, 3);
        assert_eq!(result.failed, 3);
        assert_eq!(result.skipped, 0);
        assert_eq!(result.results.len(), 6);
        assert_eq!(statuses(&result)[1], "failed");
        assert_eq!(result.results[5].message.as_deref(), Some("驱动拒绝"));
    }

    #[test]
    fn queue_targets_retry_in_deterministic_order_and_deduplicate() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let targets = vec![
            target("b", 2),
            target("a", 1),
            target("b", 2),
            target("a", 3),
        ];
        let plan = build_batch_plan(&items, "queue", 3, Some(&targets)).expect("targets plan");
        let control = Arc::new(BatchControl::new());
        let executed = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let executed_for_run = Arc::clone(&executed);

        let result = drive_plan(
            plan,
            control,
            Duration::from_secs(5),
            move |item| {
                executed_for_run
                    .lock()
                    .unwrap()
                    .push(item.queue_item_id.clone());
                Ok(())
            },
            |_event| {},
        );

        assert_eq!(*executed.lock().unwrap(), vec!["a", "b", "a"]);
        assert_eq!(set_indexes(&result), vec![Some(1), Some(2), Some(3)]);
        assert_eq!(result.succeeded, 3);
    }

    #[test]
    fn batch_mode_executes_each_item_once_without_set_index() {
        let items = vec![payload("a"), payload("b")];
        let plan = build_batch_plan(&items, "batch", 1, None).expect("batch plan");
        assert_eq!(plan.units.len(), 2);
        assert!(plan
            .units
            .iter()
            .all(|unit| unit.set_index.is_none() && unit.set_total.is_none()));
        let control = Arc::new(BatchControl::new());
        let mut events = Vec::new();
        let result = drive_plan(
            plan,
            control,
            Duration::from_secs(5),
            |_item| Ok(()),
            |event| events.push(event),
        );

        assert_eq!(result.succeeded, 2);
        assert_eq!(set_indexes(&result), vec![None, None]);
        assert!(events.iter().all(|event| match event {
            BatchEvent::Started {
                set_index,
                set_total,
                ..
            }
            | BatchEvent::Finished {
                set_index,
                set_total,
                ..
            } => set_index.is_none() && set_total.is_none(),
            _ => true,
        }));
    }

    #[test]
    fn rejects_invalid_mode_sets_and_targets() {
        let items = vec![payload("a"), payload("b")];

        let mode_error = build_batch_plan(&items, "turbo", 1, None).unwrap_err();
        assert!(mode_error.contains("printMode"));
        assert!(mode_error.contains("queue"));

        let zero_sets = build_batch_plan(&items, "queue", 0, None).unwrap_err();
        assert!(zero_sets.contains("queueSets"));
        let too_many_sets = build_batch_plan(&items, "queue", 1000, None).unwrap_err();
        assert!(too_many_sets.contains("queueSets"));

        let batch_sets = build_batch_plan(&items, "batch", 2, None).unwrap_err();
        assert!(batch_sets.contains("queueSets"));
        let batch_targets =
            build_batch_plan(&items, "batch", 1, Some(&[target("a", 1)])).unwrap_err();
        assert!(batch_targets.contains("targets"));

        let empty_targets = build_batch_plan(&items, "queue", 2, Some(&[])).unwrap_err();
        assert!(empty_targets.contains("targets"));
        let unknown_item =
            build_batch_plan(&items, "queue", 2, Some(&[target("zzz", 1)])).unwrap_err();
        assert!(unknown_item.contains("zzz"));
        let bad_set = build_batch_plan(&items, "queue", 2, Some(&[target("a", 3)])).unwrap_err();
        assert!(bad_set.contains("setIndex"));
        let zero_set = build_batch_plan(&items, "queue", 2, Some(&[target("a", 0)])).unwrap_err();
        assert!(zero_set.contains("setIndex"));
    }

    #[test]
    fn queue_mode_accepts_999_sets_boundary_and_rejects_out_of_range() {
        let items = vec![payload("a"), payload("b")];
        let plan = build_batch_plan(&items, "queue", 999, None).expect("999 套应通过");
        assert_eq!(plan.queue_sets, 999);
        assert_eq!(plan.set_total, Some(999));
        assert_eq!(plan.units.len(), 1998);
        assert_eq!(plan.units[0].item.queue_item_id, "a");
        assert_eq!(plan.units[0].set_index, Some(1));
        assert_eq!(plan.units[0].set_total, Some(999));
        assert_eq!(plan.units[1].item.queue_item_id, "b");
        assert_eq!(plan.units[1].set_index, Some(1));
        assert_eq!(plan.units[1996].item.queue_item_id, "a");
        assert_eq!(plan.units[1996].set_index, Some(999));
        assert_eq!(plan.units[1997].item.queue_item_id, "b");
        assert_eq!(plan.units[1997].set_index, Some(999));
        assert!(plan
            .units
            .iter()
            .all(|unit| unit.set_total == Some(999) && unit.set_index.is_some()));
        let sets: Vec<u32> = plan
            .units
            .iter()
            .filter_map(|unit| unit.set_index)
            .collect();
        assert!(sets.windows(2).all(|pair| pair[0] <= pair[1]));
        assert_eq!(sets[0], 1);
        assert_eq!(*sets.last().unwrap(), 999);

        let zero = build_batch_plan(&items, "queue", 0, None).unwrap_err();
        assert!(zero.contains("queueSets"));
        assert!(zero.contains("1–999"));
        let thousand = build_batch_plan(&items, "queue", 1000, None).unwrap_err();
        assert!(thousand.contains("queueSets"));
        assert!(thousand.contains("1–999"));
    }

    #[test]
    fn queue_mode_pause_and_cancel_still_work() {
        let items = vec![payload("a"), payload("b")];
        let plan = build_batch_plan(&items, "queue", 3, None).expect("queue plan");
        let control = Arc::new(BatchControl::new());
        let control_for_exec = Arc::clone(&control);
        let mut events = Vec::new();

        let result = drive_plan(
            plan,
            control,
            Duration::from_secs(5),
            move |item| {
                if item.queue_item_id == "a" {
                    control_for_exec.pause();
                    control_for_exec.cancel();
                }
                Ok(())
            },
            |event| events.push(event),
        );

        assert_eq!(result.results[0].status, "succeeded");
        assert_eq!(result.results[0].set_index, Some(1));
        assert_eq!(result.succeeded, 1);
        assert_eq!(result.skipped, 5);
        assert!(result
            .results
            .iter()
            .skip(1)
            .all(|item| item.status == "skipped"));
        assert!(events
            .iter()
            .any(|event| matches!(event, BatchEvent::Cancelled)));
    }

    #[test]
    fn queue_mode_timeout_reports_set_and_pauses() {
        let items = vec![payload("slow"), payload("next")];
        let plan = build_batch_plan(&items, "queue", 2, None).expect("queue plan");
        let control = Arc::new(BatchControl::new());
        let control_for_helper = Arc::clone(&control);
        let mut events = Vec::new();
        let helper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(350));
            assert!(control_for_helper.is_paused());
            control_for_helper.cancel();
        });

        let result = drive_plan(
            plan,
            Arc::clone(&control),
            Duration::from_millis(120),
            |item| {
                if item.queue_item_id == "slow" {
                    std::thread::sleep(Duration::from_secs(2));
                }
                Ok(())
            },
            |event| events.push(event),
        );
        helper.join().expect("helper thread");

        assert_eq!(result.results[0].status, "failed");
        assert_eq!(result.results[0].set_index, Some(1));
        assert_eq!(result.skipped, 3);
        let timeout_event = events
            .iter()
            .find_map(|event| match event {
                BatchEvent::TimedOut {
                    set_index,
                    set_total,
                    ..
                } => Some((*set_index, *set_total)),
                _ => None,
            })
            .expect("timeout event");
        assert_eq!(timeout_event, (Some(1), Some(2)));
    }
}

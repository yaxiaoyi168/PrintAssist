import type {
  PrintJobResultItem,
  PrintJobSummary,
  PrintMode,
  PrintSummaryMeta,
  QueueItem,
} from './queueTypes';
import { QUEUE_SETS_MAX, QUEUE_SETS_MIN } from './queueTypes';
import type { PrintTarget } from '../shared/contracts/printJob';

export interface PrintableSelectionOptions {
  /** 只重试上一批失败的项目，用于「重试失败」入口。 */
  onlyFailed: boolean;
  /** onlyFailed 为 true 时要重试的队列项 id；为 false 时忽略。 */
  failedIds: ReadonlySet<string>;
}

/**
 * 选出本次要下发的队列项。
 *
 * 契约：返回值严格保持入参数组顺序。调用方传的是队列显示顺序（即用户拖拽后的
 * 人工顺序），因此返回值顺序就是打印下发顺序。本函数只做筛选，绝不对顺序做二次调整。
 */
export function selectPrintableItems(
  items: QueueItem[],
  options: PrintableSelectionOptions,
): QueueItem[] {
  return items.filter((item) => {
    if (options.onlyFailed) {
      // 只重试上一批失败项，绝不动同批次里其它待打印文件。
      return options.failedIds.has(item.id);
    }
    return item.status !== 'succeeded' && item.kind !== 'unknown';
  });
}

/**
 * 选出上一批已打印成功的队列项，用于「重新打印已成功项」。
 *
 * 契约与 selectPrintableItems 一致：只做筛选，保持队列显示顺序。
 * 仅上一批结果中的成功项会入选，旧批次的成功项不会被顺带重打。
 */
export function selectSucceededItems(
  items: QueueItem[],
  succeededIds: ReadonlySet<string>,
): QueueItem[] {
  return items.filter(
    (item) => item.status === 'succeeded' && succeededIds.has(item.id),
  );
}

/**
 * 规范化队列套数：非有限数（NaN / ±Infinity / 非数字）回落到最小值 1，
 * 小数四舍五入为整数，再 clamp 到 1..=999。
 */
export function clampQueueSets(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return QUEUE_SETS_MIN;
  }
  const rounded = Math.round(value);
  return Math.min(QUEUE_SETS_MAX, Math.max(QUEUE_SETS_MIN, rounded));
}

/** 规范化套次编号：缺失或非法时兜底为第 1 套。 */
export function normalizeQueueSetIndex(setIndex: number | null | undefined): number {
  if (typeof setIndex !== 'number' || !Number.isFinite(setIndex) || setIndex < 1) {
    return 1;
  }
  return Math.floor(setIndex);
}

/**
 * 从上一批结果中选出队列模式需要补打的「文件 × 套次」单元。
 *
 * - 只取 status === 'failed' 的单元，按 queueItemId + setIndex 去重；
 * - 缺失/非法 setIndex 防御性按第 1 套处理；
 * - 排序：套次升序；同一套内按 orderedQueueItemIds（队列显示顺序）排列，
 *   不在队列里的 id 排在已知项之后并保持出现顺序。
 */
export function selectFailedQueueTargets(
  results: ReadonlyArray<PrintJobResultItem>,
  orderedQueueItemIds: ReadonlyArray<string>,
): PrintTarget[] {
  const orderRank = new Map<string, number>();
  orderedQueueItemIds.forEach((id, index) => {
    if (!orderRank.has(id)) orderRank.set(id, index);
  });
  let unknownRank = orderedQueueItemIds.length;
  const seen = new Set<string>();
  const entries: Array<{ target: PrintTarget; setIndex: number; rank: number; seq: number }> = [];

  results.forEach((result, seq) => {
    if (result.status !== 'failed') return;
    const setIndex = normalizeQueueSetIndex(result.setIndex);
    const key = `${result.queueItemId}::${setIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    const rank = orderRank.get(result.queueItemId) ?? unknownRank++;
    entries.push({
      target: { queueItemId: result.queueItemId, setIndex },
      setIndex,
      rank,
      seq,
    });
  });

  entries.sort((a, b) => a.setIndex - b.setIndex || a.rank - b.rank || a.seq - b.seq);
  return entries.map((entry) => entry.target);
}

export function createPrintSummary(
  results: PrintJobResultItem[],
  meta?: PrintSummaryMeta,
): PrintJobSummary {
  const summary: PrintJobSummary = {
    succeeded: results.filter((resultItem) => resultItem.status === 'succeeded').length,
    failed: results.filter((resultItem) => resultItem.status === 'failed').length,
    skipped: results.filter((resultItem) => resultItem.status === 'skipped').length,
    results,
  };
  if (meta?.printMode !== undefined) {
    summary.printMode = meta.printMode;
  }
  if (meta?.queueSets !== undefined) {
    summary.queueSets = meta.queueSets;
  }
  return summary;
}

function queueUnitKey(result: PrintJobResultItem): string {
  return `${result.queueItemId}::${normalizeQueueSetIndex(result.setIndex)}`;
}

export interface MergeQueueRetryOptions {
  /** 合并后 summary 的 printMode，缺省为 'queue'。 */
  printMode?: PrintMode;
  /** 合并后 summary 的 queueSets，缺省时不写该字段。 */
  queueSets?: number;
}

/**
 * 把队列模式「仅重试失败项」的局部结果合并回原批次结果。
 *
 * - 按 (queueItemId, setIndex) 对齐（缺失 setIndex 规范化按 1 套）；
 * - 保留原单元顺序，命中的位置替换为新结果，新出现的追加到末尾；
 * - 用 createPrintSummary 重算 succeeded/failed/skipped 并附加 printMode/queueSets。
 */
export function mergeQueueRetryResults(
  baseResults: ReadonlyArray<PrintJobResultItem>,
  retryResults: ReadonlyArray<PrintJobResultItem>,
  options?: MergeQueueRetryOptions,
): PrintJobSummary {
  const merged: PrintJobResultItem[] = [...baseResults];
  const indexByKey = new Map<string, number>();
  merged.forEach((result, index) => {
    const key = queueUnitKey(result);
    if (!indexByKey.has(key)) {
      indexByKey.set(key, index);
    }
  });
  for (const retryResult of retryResults) {
    const key = queueUnitKey(retryResult);
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      merged[existingIndex] = retryResult;
    } else {
      indexByKey.set(key, merged.length);
      merged.push(retryResult);
    }
  }
  const meta: PrintSummaryMeta = {
    printMode: options?.printMode ?? 'queue',
    ...(options?.queueSets !== undefined ? { queueSets: options.queueSets } : {}),
  };
  return createPrintSummary(merged, meta);
}

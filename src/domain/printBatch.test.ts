import { describe, expect, it } from 'vitest';
import {
  clampQueueSets,
  mergeQueueRetryResults,
  normalizeQueueSetIndex,
  selectFailedQueueTargets,
  selectPrintableItems,
  selectSucceededItems,
} from './printBatch';
import type { PrintJobResultItem, QueueItem, QueueItemStatus } from './queueTypes';

function makeItem(id: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    path: `C:\\docs\\${id}.pdf`,
    fileName: `${id}.pdf`,
    kind: 'pdf',
    pageCount: 1,
    status: 'ready',
    override: {},
    addedAt: 0,
    modifiedAt: null,
    createdAt: null,
    ...overrides,
  };
}

const none = new Set<string>();

describe('selectPrintableItems', () => {
  it('保持入参顺序：拖拽后的顺序就是下发顺序', () => {
    // 用户把 c 拖到最前，队列数组随之变成 c、a、b。
    const items = [makeItem('c'), makeItem('a'), makeItem('b')];

    const selected = selectPrintableItems(items, { onlyFailed: false, failedIds: none });

    expect(selected.map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('筛选时不打乱剩余项的相对顺序', () => {
    const statuses: QueueItemStatus[] = ['succeeded', 'ready', 'failed', 'ready'];
    const items = statuses.map((status, index) => makeItem(`f${index}`, { status }));

    const selected = selectPrintableItems(items, { onlyFailed: false, failedIds: none });

    // succeeded 被排除，其余保持原相对次序。
    expect(selected.map((item) => item.id)).toEqual(['f1', 'f2', 'f3']);
  });

  it('排除不支持的文件类型', () => {
    const items = [makeItem('ok'), makeItem('bad', { kind: 'unknown', status: 'failed' })];

    const selected = selectPrintableItems(items, { onlyFailed: false, failedIds: none });

    expect(selected.map((item) => item.id)).toEqual(['ok']);
  });

  it('onlyFailed 只取失败项，且保持它们在队列里的先后', () => {
    const items = [
      makeItem('a', { status: 'failed' }),
      makeItem('b', { status: 'ready' }),
      makeItem('c', { status: 'failed' }),
    ];
    const failedIds = new Set(['c', 'a']);

    const selected = selectPrintableItems(items, { onlyFailed: true, failedIds });

    expect(selected.map((item) => item.id)).toEqual(['a', 'c']);
  });

  it('onlyFailed 但空失败集合时不下发任何项目', () => {
    const items = [makeItem('a', { status: 'ready' })];

    const selected = selectPrintableItems(items, { onlyFailed: true, failedIds: none });

    expect(selected).toEqual([]);
  });

  it('selectSucceededItems 只取上一批结果中的成功项并保持队列顺序', () => {
    const items = [
      makeItem('old', { status: 'succeeded' }),
      makeItem('a', { status: 'succeeded' }),
      makeItem('ready', { status: 'ready' }),
      makeItem('b', { status: 'succeeded' }),
      makeItem('failed', { status: 'failed' }),
    ];
    const succeededIds = new Set(['b', 'a', 'ready', 'failed']);

    const selected = selectSucceededItems(items, succeededIds);

    // 只保留状态为 succeeded 且在上一批结果集合里的项，顺序不变。
    expect(selected.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('selectSucceededItems 空集合时不下发任何项目', () => {
    const items = [makeItem('a', { status: 'succeeded' })];

    expect(selectSucceededItems(items, none)).toEqual([]);
  });
});

describe('clampQueueSets', () => {
  it('合法整数原样保留', () => {
    expect(clampQueueSets(1)).toBe(1);
    expect(clampQueueSets(3)).toBe(3);
    expect(clampQueueSets(999)).toBe(999);
  });

  it('越界值 clamp 到 1..=999', () => {
    expect(clampQueueSets(0)).toBe(1);
    expect(clampQueueSets(-8)).toBe(1);
    expect(clampQueueSets(1000)).toBe(999);
    expect(clampQueueSets(1e9)).toBe(999);
  });

  it('小数四舍五入为整数后再 clamp', () => {
    expect(clampQueueSets(3.4)).toBe(3);
    expect(clampQueueSets(3.6)).toBe(4);
    expect(clampQueueSets(0.4)).toBe(1);
    expect(clampQueueSets(998.6)).toBe(999);
  });

  it('NaN / Infinity / 非数字回落到 1', () => {
    expect(clampQueueSets(Number.NaN)).toBe(1);
    expect(clampQueueSets(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampQueueSets(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(clampQueueSets('5' as unknown as number)).toBe(1);
  });
});

describe('normalizeQueueSetIndex', () => {
  it('缺失或非法套次兜底为 1', () => {
    expect(normalizeQueueSetIndex(undefined)).toBe(1);
    expect(normalizeQueueSetIndex(null)).toBe(1);
    expect(normalizeQueueSetIndex(0)).toBe(1);
    expect(normalizeQueueSetIndex(Number.NaN)).toBe(1);
    expect(normalizeQueueSetIndex(2)).toBe(2);
  });
});

describe('selectFailedQueueTargets', () => {
  const result = (
    queueItemId: string,
    status: PrintJobResultItem['status'],
    setIndex?: number,
  ): PrintJobResultItem => ({
    queueItemId,
    path: `C:\\docs\\${queueItemId}.pdf`,
    fileName: `${queueItemId}.pdf`,
    status,
    ...(setIndex === undefined ? {} : { setIndex }),
  });

  it('只取失败单元，按套次升序、同套内按队列显示顺序排序', () => {
    const results = [
      result('a', 'failed', 3),
      result('b', 'succeeded', 1),
      result('b', 'failed', 2),
      result('a', 'failed', 1),
      result('b', 'failed', 1),
      result('c', 'failed', 2),
    ];

    const targets = selectFailedQueueTargets(results, ['b', 'a', 'c']);

    expect(targets).toEqual([
      { queueItemId: 'b', setIndex: 1 },
      { queueItemId: 'a', setIndex: 1 },
      { queueItemId: 'b', setIndex: 2 },
      { queueItemId: 'c', setIndex: 2 },
      { queueItemId: 'a', setIndex: 3 },
    ]);
  });

  it('按 queueItemId + setIndex 去重', () => {
    const results = [
      result('a', 'failed', 2),
      result('a', 'failed', 2),
      result('a', 'failed', 1),
      result('a', 'failed', 1),
    ];

    expect(selectFailedQueueTargets(results, ['a'])).toEqual([
      { queueItemId: 'a', setIndex: 1 },
      { queueItemId: 'a', setIndex: 2 },
    ]);
  });

  it('缺失 setIndex 时按第 1 套处理', () => {
    const results = [result('a', 'failed'), result('b', 'failed', 2)];

    expect(selectFailedQueueTargets(results, ['a', 'b'])).toEqual([
      { queueItemId: 'a', setIndex: 1 },
      { queueItemId: 'b', setIndex: 2 },
    ]);
  });

  it('不在队列顺序里的 id 排在已知项之后', () => {
    const results = [result('ghost', 'failed', 1), result('a', 'failed', 1)];

    expect(selectFailedQueueTargets(results, ['a'])).toEqual([
      { queueItemId: 'a', setIndex: 1 },
      { queueItemId: 'ghost', setIndex: 1 },
    ]);
  });

  it('没有失败单元时返回空数组', () => {
    expect(selectFailedQueueTargets([result('a', 'succeeded', 1)], ['a'])).toEqual([]);
  });
});
describe('mergeQueueRetryResults', () => {
  const unit = (
    queueItemId: string,
    setIndex: number | undefined,
    status: PrintJobResultItem['status'],
    message?: string,
  ): PrintJobResultItem => ({
    queueItemId,
    path: `C:\\docs\\${queueItemId}.pdf`,
    fileName: `${queueItemId}.pdf`,
    status,
    ...(message === undefined ? {} : { message }),
    ...(setIndex === undefined ? {} : { setIndex }),
  });

  it('按 (queueItemId, setIndex) 原位替换命中单元、保留原顺序并重算计数', () => {
    const base = [
      unit('a', 1, 'succeeded'),
      unit('b', 1, 'succeeded'),
      unit('a', 2, 'failed', '打印机离线'),
      unit('b', 2, 'succeeded'),
      unit('a', 3, 'succeeded'),
      unit('b', 3, 'succeeded'),
    ];
    const retry = [unit('a', 2, 'succeeded')];

    const summary = mergeQueueRetryResults(base, retry, { queueSets: 3 });

    expect(summary.results).toHaveLength(6);
    expect(summary.results.map((r) => `${r.queueItemId}:${r.setIndex}:${r.status}`)).toEqual([
      'a:1:succeeded',
      'b:1:succeeded',
      'a:2:succeeded',
      'b:2:succeeded',
      'a:3:succeeded',
      'b:3:succeeded',
    ]);
    expect(summary.results[2]).toBe(retry[0]);
    expect(summary.succeeded).toBe(6);
    expect(summary.failed).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.printMode).toBe('queue');
    expect(summary.queueSets).toBe(3);
  });

  it('重试后出现的新单元追加到末尾，仍失败计入 failed', () => {
    const base = [unit('a', 1, 'failed', 'x'), unit('b', 1, 'succeeded')];
    const retry = [unit('a', 1, 'failed', 'y'), unit('c', 2, 'skipped')];

    const summary = mergeQueueRetryResults(base, retry, { printMode: 'queue', queueSets: 2 });

    expect(summary.results.map((r) => `${r.queueItemId}:${r.setIndex}:${r.status}`)).toEqual([
      'a:1:failed',
      'b:1:succeeded',
      'c:2:skipped',
    ]);
    expect(summary.failed).toBe(1);
    expect(summary.succeeded).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.results[0].message).toBe('y');
  });

  it('缺失 setIndex 时规范化按第 1 套对齐', () => {
    const base = [unit('a', 1, 'failed', 'old'), unit('a', 2, 'succeeded')];
    const retry = [unit('a', undefined, 'succeeded')];

    const summary = mergeQueueRetryResults(base, retry, { queueSets: 2 });

    expect(summary.results).toHaveLength(2);
    expect(summary.results[0]).toBe(retry[0]);
    expect(summary.results[1].setIndex).toBe(2);
    expect(summary.succeeded).toBe(2);
  });

  it('空 base 时直接把重试单元作为全量结果，meta 缺省不写 queueSets', () => {
    const summary = mergeQueueRetryResults([], [unit('a', 1, 'succeeded')]);

    expect(summary.results).toHaveLength(1);
    expect(summary.printMode).toBe('queue');
    expect(summary.queueSets).toBeUndefined();
  });
});

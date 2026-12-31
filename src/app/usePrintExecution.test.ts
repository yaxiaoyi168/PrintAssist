// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrintBatchProgress } from '../api/nativeBridge';
import { createDefaultGlobalSettings } from '../domain/printSettings';
import { createEmptyQueueState, type QueueState } from '../domain/queueTypes';
import type { PrintQueueItemPayload } from '../shared/contracts/printJob';
import type { SettingAvailability } from '../domain/printSettings';

const mocks = vi.hoisted(() => {
  const message = {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  };
  const modalConfirm = vi.fn((config: { onOk?: () => void }) => {
    config.onOk?.();
  });
  let progressListener: ((progress: PrintBatchProgress) => void) | null = null;
  return {
    message,
    modalConfirm,
    setProgressListener: (listener: ((progress: PrintBatchProgress) => void) | null) => {
      progressListener = listener;
    },
    emitProgress: (progress: PrintBatchProgress) => {
      progressListener?.(progress);
    },
    runPrintBatch: vi.fn(),
    pausePrintBatch: vi.fn(),
    resumePrintBatch: vi.fn(),
    cancelPrintBatch: vi.fn(),
  };
});

vi.mock('antd', () => ({
  App: {
    useApp: () => ({
      message: mocks.message,
      modal: { confirm: mocks.modalConfirm },
    }),
  },
}));

vi.mock('../api/nativeBridge', () => ({
  runPrintBatch: mocks.runPrintBatch,
  pausePrintBatch: mocks.pausePrintBatch,
  resumePrintBatch: mocks.resumePrintBatch,
  cancelPrintBatch: mocks.cancelPrintBatch,
  subscribePrintBatchProgress: (listener: (progress: PrintBatchProgress) => void) => {
    mocks.setProgressListener(listener);
    return () => mocks.setProgressListener(null);
  },
  pdfErrorMessage: (message: string) => message,
  toErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  appendLogEntries: vi.fn().mockResolvedValue(undefined),
}));

import { queueReducer } from '../features/queue/queueReducer';
import { usePrintExecution } from './usePrintExecution';

const availability: SettingAvailability = {
  colorEnabled: true,
  duplexEnabled: true,
  flipEnabled: true,
  printEnabled: true,
  reasons: [],
};

const okResult = (overrides: Record<string, unknown> = {}) => ({
  succeeded: 1,
  failed: 0,
  skipped: 0,
  results: [
    {
      queueItemId: 'item-a',
      path: 'C:\\docs\\a.pdf',
      fileName: 'a.pdf',
      status: 'succeeded',
      ...overrides,
    },
  ],
});

function makeQueueState(overrides: Partial<QueueState> = {}): QueueState {
  const base: QueueState = {
    ...createEmptyQueueState(),
    items: [
      {
        id: 'item-a',
        path: 'C:\\docs\\a.pdf',
        fileName: 'a.pdf',
        kind: 'pdf',
        pageCount: 2,
        status: 'ready',
        override: {},
        addedAt: 1,
        modifiedAt: null,
        createdAt: null,
      },
      {
        id: 'item-b',
        path: 'C:\\docs\\b.pdf',
        fileName: 'b.pdf',
        kind: 'pdf',
        pageCount: 2,
        status: 'ready',
        override: {},
        addedAt: 2,
        modifiedAt: null,
        createdAt: null,
      },
    ],
  };
  return { ...base, ...overrides, items: overrides.items ?? base.items };
}

function renderExecution(queueState: QueueState) {
  const dispatch = vi.fn();
  const onCloseSettingsDrawer = vi.fn();
  const hook = renderHook(
    ({ state }: { state: QueueState }) =>
      usePrintExecution({
        queueState: state,
        dispatch,
        globalSettings: createDefaultGlobalSettings('测试打印机'),
        availability,
        onCloseSettingsDrawer,
      }),
    { initialProps: { state: queueState } },
  );
  return { ...hook, dispatch, onCloseSettingsDrawer };
}

function lastRequest(): {
  items: PrintQueueItemPayload[];
  printMode?: string;
  queueSets?: number;
  targets?: Array<{ queueItemId: string; setIndex: number }>;
} {
  const calls = mocks.runPrintBatch.mock.calls;
  return calls[calls.length - 1][0];
}

describe('usePrintExecution 队列打印', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.runPrintBatch.mockResolvedValue(okResult());
  });

  it('批量模式 executePrint 请求与原实现一致（只传 items）', async () => {
    const { result, dispatch } = renderExecution(makeQueueState({ printMode: 'batch' }));

    await act(async () => {
      await result.current.executePrint(false);
    });

    const request = lastRequest();
    expect(Object.keys(request)).toEqual(['items']);
    expect(request.items.map((item) => item.queueItemId)).toEqual(['item-a', 'item-b']);
    expect(dispatch).toHaveBeenCalledWith({ type: 'begin_print', ids: ['item-a', 'item-b'] });
    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    expect(finishCall?.[0].summary.printMode).toBe('batch');
    expect(finishCall?.[0].summary.queueSets).toBe(1);
  });

  it('队列模式 executePrint(false) 传 printMode 与 queueSets', async () => {
    const { result } = renderExecution(
      makeQueueState({ printMode: 'queue', queueSets: 3 }),
    );

    await act(async () => {
      await result.current.executePrint(false);
    });

    const request = lastRequest();
    expect(request.printMode).toBe('queue');
    expect(request.queueSets).toBe(3);
    expect(request.targets).toBeUndefined();
    expect(request.items.map((item) => item.queueItemId)).toEqual(['item-a', 'item-b']);
  });

  it('队列模式仅重试失败：按失败的文件×套次生成 targets 与最小 items', async () => {
    mocks.runPrintBatch.mockResolvedValue({
      succeeded: 2,
      failed: 1,
      skipped: 0,
      results: [
        {
          queueItemId: 'item-a',
          path: 'C:\\docs\\a.pdf',
          fileName: 'a.pdf',
          status: 'failed',
          setIndex: 2,
          message: '驱动拒绝',
        },
      ],
    });
    const queueState = makeQueueState({
      printMode: 'queue',
      queueSets: 3,
      lastSummary: {
        succeeded: 4,
        failed: 2,
        skipped: 0,
        printMode: 'queue',
        queueSets: 3,
        results: [
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'failed', setIndex: 2, message: '驱动拒绝' },
          { queueItemId: 'item-b', path: 'b', fileName: 'b.pdf', status: 'succeeded', setIndex: 1 },
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'failed', setIndex: 1, message: '离线' },
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'failed', setIndex: 2, message: '驱动拒绝' },
        ],
      },
      items: makeQueueState().items.map((item) => ({ ...item, status: 'failed' as const })),
    });
    const { result } = renderExecution(queueState);

    await act(async () => {
      await result.current.executePrint(true);
    });

    const request = lastRequest();
    expect(request.printMode).toBe('queue');
    expect(request.queueSets).toBe(3);
    expect(request.items.map((item) => item.queueItemId)).toEqual(['item-a']);
    expect(request.targets).toEqual([
      { queueItemId: 'item-a', setIndex: 1 },
      { queueItemId: 'item-a', setIndex: 2 },
    ]);
  });

  it('队列模式进度事件填充套次与文件序号，失败消息带套次前缀且不被后续套成功覆盖', async () => {
    let resolveBatch: (value: unknown) => void = () => undefined;
    mocks.runPrintBatch.mockReturnValue(
      new Promise((resolve) => {
        resolveBatch = resolve;
      }),
    );
    const { result, dispatch } = renderExecution(
      makeQueueState({ printMode: 'queue', queueSets: 2 }),
    );

    let runPromise: Promise<void> = Promise.resolve();
    act(() => {
      runPromise = result.current.executePrint(false);
    });

    await waitFor(() => expect(mocks.runPrintBatch).toHaveBeenCalled());

    act(() => {
      mocks.emitProgress({
        kind: 'started',
        queueItemId: 'item-b',
        completed: 0,
        total: 4,
        setIndex: 1,
        setTotal: 2,
      });
    });
    expect(result.current.batchProgress).toEqual({
      completed: 0,
      total: 4,
      setIndex: 1,
      setTotal: 2,
      itemIndex: 2,
      itemTotal: 2,
      queueItemId: 'item-b',
    });

    act(() => {
      mocks.emitProgress({
        kind: 'finished',
        queueItemId: 'item-a',
        status: 'failed',
        message: '打印机离线',
        completed: 1,
        total: 4,
        setIndex: 1,
      });
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'set_item_status',
      id: 'item-a',
      status: 'failed',
      errorMessage: '第 1 套：打印机离线',
    });

    dispatch.mockClear();
    // 第 2 套开始：已失败过的文件不再被改回 printing，保持失败态直到结束聚合。
    act(() => {
      mocks.emitProgress({
        kind: 'started',
        queueItemId: 'item-a',
        completed: 2,
        total: 4,
        setIndex: 2,
      });
    });
    expect(
      dispatch.mock.calls.some(
        ([action]) => action.type === 'set_item_status' && action.status === 'printing',
      ),
    ).toBe(false);

    act(() => {
      mocks.emitProgress({
        kind: 'finished',
        queueItemId: 'item-a',
        status: 'succeeded',
        completed: 3,
        total: 4,
        setIndex: 2,
      });
    });
    // 先前已失败：后续套成功不得把行状态覆盖成 succeeded。
    expect(
      dispatch.mock.calls.some(
        ([action]) => action.type === 'set_item_status' && action.status === 'succeeded',
      ),
    ).toBe(false);

    await act(async () => {
      resolveBatch({
        succeeded: 3,
        failed: 1,
        skipped: 0,
        results: [
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'failed', setIndex: 1, message: '打印机离线' },
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'succeeded', setIndex: 2 },
        ],
      });
      await runPromise;
    });

    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    expect(finishCall?.[0].summary.printMode).toBe('queue');
    expect(finishCall?.[0].summary.queueSets).toBe(2);
    expect(result.current.batchProgress).toBeNull();
  });

  it('队列模式下单文件快捷打印仍按批量请求，不带队列字段', async () => {
    const queueState = makeQueueState({ printMode: 'queue', queueSets: 5 });
    const { result } = renderExecution(queueState);

    await act(async () => {
      await result.current.executeSinglePrint(queueState.items[0], {});
    });

    const request = lastRequest();
    expect(Object.keys(request)).toEqual(['items']);
    expect(request.items).toHaveLength(1);
    expect(request.items[0].queueItemId).toBe('item-a');
  });

  it('队列模式重新打印已成功项：确认文案注明套数并整套重打', async () => {
    mocks.runPrintBatch.mockResolvedValue({
      succeeded: 2,
      failed: 0,
      skipped: 0,
      results: [
        { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'succeeded', setIndex: 1 },
        { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'succeeded', setIndex: 2 },
      ],
    });
    const queueState = makeQueueState({
      printMode: 'queue',
      queueSets: 2,
      items: makeQueueState().items.map((item) => ({ ...item, status: 'succeeded' as const })),
      lastSummary: {
        succeeded: 2,
        failed: 0,
        skipped: 0,
        printMode: 'queue',
        queueSets: 2,
        results: [
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'succeeded', setIndex: 1 },
          { queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'succeeded', setIndex: 2 },
        ],
      },
    });
    const { result } = renderExecution(queueState);

    await act(async () => {
      await result.current.executeReprintSucceeded();
    });

    const confirmConfig = mocks.modalConfirm.mock.calls[0][0] as { content: string };
    expect(confirmConfig.content).toContain('将按当前队列套数 2 套整套重打');
    const request = lastRequest();
    expect(request.printMode).toBe('queue');
    expect(request.queueSets).toBe(2);
    expect(request.targets).toBeUndefined();
    expect(request.items.map((item) => item.queueItemId)).toEqual(['item-a']);
  });
});

describe('usePrintExecution 队列重试语义修复', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const unit = (
    queueItemId: string,
    setIndex: number,
    status: 'succeeded' | 'failed' | 'skipped',
    message?: string,
  ) => ({
    queueItemId,
    path: `C:\\docs\\${queueItemId}.pdf`,
    fileName: `${queueItemId}.pdf`,
    status,
    setIndex,
    ...(message ? { message } : {}),
  });

  it('A 第 2 套失败后仅重试该单元：合并回 6 个单元全成功，随后重新打印已成功项选到 A 和 B', async () => {
    const baseResults = [
      unit('item-a', 1, 'succeeded'),
      unit('item-b', 1, 'succeeded'),
      unit('item-a', 2, 'failed', '打印机离线'),
      unit('item-b', 2, 'succeeded'),
      unit('item-a', 3, 'succeeded'),
      unit('item-b', 3, 'succeeded'),
    ];
    const initialState: QueueState = makeQueueState({
      printMode: 'queue',
      queueSets: 3,
      items: makeQueueState().items.map((item) => ({
        ...item,
        status: item.id === 'item-a' ? ('failed' as const) : ('succeeded' as const),
      })),
      lastSummary: {
        succeeded: 5,
        failed: 1,
        skipped: 0,
        printMode: 'queue',
        queueSets: 3,
        results: baseResults,
      },
    });
    mocks.runPrintBatch
      .mockResolvedValueOnce({
        succeeded: 1,
        failed: 0,
        skipped: 0,
        results: [unit('item-a', 2, 'succeeded')],
      })
      .mockResolvedValueOnce({
        succeeded: 6,
        failed: 0,
        skipped: 0,
        results: baseResults.map((entry) => ({ ...entry, status: 'succeeded', message: undefined })),
      });
    const { result, dispatch, rerender } = renderExecution(initialState);

    await act(async () => {
      await result.current.executePrint(true);
    });

    const retryRequest = lastRequest();
    expect(retryRequest.printMode).toBe('queue');
    expect(retryRequest.queueSets).toBe(3);
    expect(retryRequest.targets).toEqual([{ queueItemId: 'item-a', setIndex: 2 }]);
    expect(retryRequest.items.map((item) => item.queueItemId)).toEqual(['item-a']);

    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    const mergedSummary = finishCall?.[0].summary;
    expect(mergedSummary.results).toHaveLength(6);
    expect(mergedSummary.results.every((entry: { status: string }) => entry.status === 'succeeded')).toBe(true);
    expect(mergedSummary.succeeded).toBe(6);
    expect(mergedSummary.failed).toBe(0);
    expect(mergedSummary.printMode).toBe('queue');
    expect(mergedSummary.queueSets).toBe(3);

    const nextState = queueReducer(initialState, {
      type: 'finish_print',
      summary: mergedSummary,
    });
    expect(nextState.items.map((item) => item.status)).toEqual(['succeeded', 'succeeded']);
    expect(nextState.items.every((item) => item.errorMessage === undefined)).toBe(true);
    rerender({ state: nextState });

    await act(async () => {
      await result.current.executeReprintSucceeded();
    });

    const reprintRequest = lastRequest();
    expect(reprintRequest.printMode).toBe('queue');
    expect(reprintRequest.queueSets).toBe(3);
    expect(reprintRequest.targets).toBeUndefined();
    expect(reprintRequest.items.map((item) => item.queueItemId)).toEqual(['item-a', 'item-b']);
  });

  it('队列模式下批量 summary 的仅重试失败只发批量请求，不带队列字段', async () => {
    mocks.runPrintBatch.mockResolvedValue({
      succeeded: 1,
      failed: 0,
      skipped: 0,
      results: [{ queueItemId: 'item-a', path: 'a', fileName: 'a.pdf', status: 'succeeded' }],
    });
    const queueState = makeQueueState({
      printMode: 'queue',
      queueSets: 4,
      items: makeQueueState().items.map((item) => ({
        ...item,
        status: item.id === 'item-a' ? ('failed' as const) : ('ready' as const),
      })),
      lastSummary: {
        succeeded: 1,
        failed: 1,
        skipped: 0,
        results: [
          {
            queueItemId: 'item-a',
            path: 'C:\\docs\\item-a.pdf',
            fileName: 'item-a.pdf',
            status: 'failed',
            message: '批量失败',
          },
          {
            queueItemId: 'item-b',
            path: 'C:\\docs\\item-b.pdf',
            fileName: 'item-b.pdf',
            status: 'succeeded',
          },
        ],
      },
    });
    const { result, dispatch } = renderExecution(queueState);

    await act(async () => {
      await result.current.executePrint(true);
    });

    const request = lastRequest();
    expect(Object.keys(request)).toEqual(['items']);
    expect(request.items.map((item) => item.queueItemId)).toEqual(['item-a']);
    expect(request.printMode).toBeUndefined();
    expect(request.queueSets).toBeUndefined();
    expect(request.targets).toBeUndefined();
    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    expect(finishCall?.[0].summary.printMode).toBe('batch');
  });

  it('批量模式下队列 summary 的仅重试失败仍按精准 targets 补打，有效套数取三者最大值', async () => {
    mocks.runPrintBatch.mockResolvedValue({
      succeeded: 1,
      failed: 0,
      skipped: 0,
      results: [unit('item-a', 5, 'succeeded')],
    });
    const queueState = makeQueueState({
      printMode: 'batch',
      queueSets: 1,
      items: makeQueueState().items.map((item) => ({
        ...item,
        status: item.id === 'item-a' ? ('failed' as const) : ('succeeded' as const),
      })),
      lastSummary: {
        succeeded: 1,
        failed: 1,
        skipped: 0,
        printMode: 'queue',
        queueSets: 3,
        results: [unit('item-a', 5, 'failed', '驱动拒绝'), unit('item-b', 1, 'succeeded')],
      },
    });
    const { result, dispatch } = renderExecution(queueState);

    await act(async () => {
      await result.current.executePrint(true);
    });

    const request = lastRequest();
    expect(request.printMode).toBe('queue');
    expect(request.queueSets).toBe(5);
    expect(request.targets).toEqual([{ queueItemId: 'item-a', setIndex: 5 }]);
    expect(request.items.map((item) => item.queueItemId)).toEqual(['item-a']);
    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    const summary = finishCall?.[0].summary;
    expect(summary.results).toHaveLength(2);
    expect(summary.results[0].status).toBe('succeeded');
    expect(summary.results[1].status).toBe('succeeded');
    expect(summary.queueSets).toBe(3);
  });

  it('失败项已从队列删除时中止精准重试并提示，不回退整套重打', async () => {
    const queueState = makeQueueState({
      printMode: 'queue',
      queueSets: 3,
      items: makeQueueState().items.filter((item) => item.id !== 'item-a'),
      lastSummary: {
        succeeded: 1,
        failed: 1,
        skipped: 0,
        printMode: 'queue',
        queueSets: 3,
        results: [unit('item-a', 2, 'failed', '打印机离线'), unit('item-b', 1, 'succeeded')],
      },
    });
    const { result, dispatch } = renderExecution(queueState);

    await act(async () => {
      await result.current.executePrint(true);
    });

    expect(mocks.runPrintBatch).not.toHaveBeenCalled();
    expect(mocks.message.warning).toHaveBeenCalledWith(
      expect.stringContaining('没有可重试的失败项'),
    );
    expect(dispatch.mock.calls.some(([action]) => action.type === 'finish_print')).toBe(false);
  });

  it('队列模式无 targets 顶层异常：按套次 × 文件顺序展开失败单元（带 setIndex）', async () => {
    mocks.runPrintBatch.mockRejectedValue(new Error('后端崩溃'));
    const { result, dispatch } = renderExecution(
      makeQueueState({ printMode: 'queue', queueSets: 2 }),
    );

    await act(async () => {
      await result.current.executePrint(false);
    });

    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    const summary = finishCall?.[0].summary;
    expect(summary.printMode).toBe('queue');
    expect(summary.queueSets).toBe(2);
    expect(summary.results).toHaveLength(4);
    expect(
      summary.results.map((r: { queueItemId: string; setIndex: number; status: string }) => `${r.queueItemId}:${r.setIndex}:${r.status}`),
    ).toEqual([
      'item-a:1:failed',
      'item-b:1:failed',
      'item-a:2:failed',
      'item-b:2:failed',
    ]);
    expect(summary.results.every((r: { message?: string }) => r.message === '后端崩溃')).toBe(true);
  });

  it('队列精准重试顶层异常：失败单元合并回原批 summary', async () => {
    mocks.runPrintBatch.mockRejectedValue(new Error('驱动异常'));
    const baseResults = [
      unit('item-a', 1, 'succeeded'),
      unit('item-b', 1, 'succeeded'),
      unit('item-a', 2, 'failed', '旧错误'),
    ];
    const queueState = makeQueueState({
      printMode: 'queue',
      queueSets: 2,
      items: makeQueueState().items.map((item) => ({
        ...item,
        status: item.id === 'item-a' ? ('failed' as const) : ('succeeded' as const),
      })),
      lastSummary: {
        succeeded: 2,
        failed: 1,
        skipped: 0,
        printMode: 'queue',
        queueSets: 2,
        results: baseResults,
      },
    });
    const { result, dispatch } = renderExecution(queueState);

    await act(async () => {
      await result.current.executePrint(true);
    });

    expect(lastRequest().targets).toEqual([{ queueItemId: 'item-a', setIndex: 2 }]);
    const finishCall = dispatch.mock.calls.find(([action]) => action.type === 'finish_print');
    const summary = finishCall?.[0].summary;
    expect(summary.results).toHaveLength(3);
    expect(summary.results.map((r: { status: string }) => r.status)).toEqual([
      'succeeded',
      'succeeded',
      'failed',
    ]);
    expect(summary.results[2].message).toBe('驱动异常');
    expect(summary.results[2].setIndex).toBe(2);
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.printMode).toBe('queue');
    expect(summary.queueSets).toBe(2);
  });
});

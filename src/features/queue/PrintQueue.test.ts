// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PrintQueue } from './PrintQueue';
import { createDefaultGlobalSettings } from '../../domain/printSettings';
import type { QueueItem } from '../../domain/queueTypes';

afterEach(cleanup);

const sampleItems: QueueItem[] = [
  {
    id: 'item-1',
    path: 'C:\\docs\\a.pdf',
    fileName: 'a.pdf',
    kind: 'pdf',
    pageCount: 4,
    status: 'ready',
    override: {},
    addedAt: 1,
    modifiedAt: null,
    createdAt: null,
  },
  {
    id: 'item-2',
    path: 'C:\\docs\\b.xlsx',
    fileName: 'b.xlsx',
    kind: 'excel',
    pageCount: null,
    status: 'ready',
    override: { colorMode: 'color' },
    addedAt: 2,
    modifiedAt: null,
    createdAt: null,
  },
];

function baseQueueProps(): Parameters<typeof PrintQueue>[0] {
  return {
    items: sampleItems,
    globalSettings: createDefaultGlobalSettings('测试打印机'),
    isPrinting: false,
    isPaused: false,
    batchProgress: null,
    onRemove: vi.fn(),
    onBatchRemove: vi.fn(),
    onOpenSettings: vi.fn(),
    onPreview: vi.fn(),
    onUpdateOverride: vi.fn(),
    onBatchUpdateOverride: vi.fn(),
    onApplyBatchPageRange: vi.fn().mockResolvedValue(undefined),
    onClearQueue: vi.fn(),
    onStartPrint: vi.fn(),
    onPausePrint: vi.fn(),
    onResumePrint: vi.fn(),
    onCancelPrint: vi.fn(),
    sortRule: { field: 'name', direction: 'asc' },
    manualOrder: false,
    onApplySort: vi.fn(),
    onReorder: vi.fn(),
  };
}

function renderQueue(overrides: Partial<Parameters<typeof PrintQueue>[0]> = {}) {
  return render(
    createElement(PrintQueue, {
      ...baseQueueProps(),
      items: sampleItems,
      globalSettings: createDefaultGlobalSettings('测试打印机'),
      isPrinting: false,
      isPaused: false,
      batchProgress: null,
      onRemove: vi.fn(),
      onBatchRemove: vi.fn(),
      onOpenSettings: vi.fn(),
      onPreview: vi.fn(),
      onUpdateOverride: vi.fn(),
      onBatchUpdateOverride: vi.fn(),
      onApplyBatchPageRange: vi.fn().mockResolvedValue(undefined),
      onClearQueue: vi.fn(),
      onStartPrint: vi.fn(),
      onPausePrint: vi.fn(),
      onResumePrint: vi.fn(),
      onCancelPrint: vi.fn(),
      sortRule: { field: 'name', direction: 'asc' },
      manualOrder: false,
      onApplySort: vi.fn(),
      onReorder: vi.fn(),
      ...overrides,
    }),
  );
}

describe('PrintQueue 2.0 组件统一与先勾选再设置约束', () => {
  it('未勾选任何文件时批量设置禁用；勾选部分文件时全选框进入 indeterminate 半选态，且浮层内无原生 select', () => {
    const { container } = renderQueue();

    const batchTrigger = container.querySelector('.btn-batch-trigger') as HTMLButtonElement;
    expect(batchTrigger).toBeTruthy();
    expect(batchTrigger.disabled).toBe(true);

    const selectAllInput = screen.getByLabelText('全选或取消全选队列文件') as HTMLInputElement;
    expect(selectAllInput.indeterminate).toBe(false);

    const firstRowCheck = screen.getByLabelText(/勾选 a\.pdf/) as HTMLInputElement;
    fireEvent.click(firstRowCheck);

    expect(selectAllInput.indeterminate).toBe(true);
    expect(batchTrigger.disabled).toBe(false);

    fireEvent.click(batchTrigger);
    expect(container.querySelector('.batch-settings-popover')).toBeTruthy();
    // 批量设置面板必须使用统一 FloatingSelect，不得回退到浏览器原生 <select>
    expect(container.querySelector('select')).toBeNull();
  });

  it('打印进行中实时展示 (completed/total) 批次进度且行内覆盖支持一键恢复默认', () => {
    const onUpdateOverride = vi.fn();
    const { rerender } = renderQueue({ onUpdateOverride });

    const resetBtn = screen.getByRole('button', { name: /恢复默认/ });
    fireEvent.click(resetBtn);
    expect(onUpdateOverride).toHaveBeenCalledWith('item-2', {});

    rerender(
      createElement(PrintQueue, {
        items: sampleItems,
        globalSettings: createDefaultGlobalSettings('测试打印机'),
        isPrinting: true,
        isPaused: false,
        batchProgress: { completed: 1, total: 2 },
        onRemove: vi.fn(),
        onBatchRemove: vi.fn(),
        onOpenSettings: vi.fn(),
        onPreview: vi.fn(),
        onUpdateOverride,
        onBatchUpdateOverride: vi.fn(),
        onApplyBatchPageRange: vi.fn().mockResolvedValue(undefined),
        onClearQueue: vi.fn(),
        onStartPrint: vi.fn(),
        onPausePrint: vi.fn(),
        onResumePrint: vi.fn(),
        onCancelPrint: vi.fn(),
        sortRule: { field: 'name', direction: 'asc' },
        manualOrder: false,
        onApplySort: vi.fn(),
        onReorder: vi.fn(),
      }),
    );

    expect(screen.getByText('打印中 (1/2)')).toBeTruthy();
  });
});

describe('PrintQueue 队列打印模式', () => {
  it('默认批量打印：展示两段模式切换且不显示队列套数步进', () => {
    const { container } = renderQueue();
    const batchBtn = screen.getByRole('button', { name: '批量打印' }) as HTMLButtonElement;
    const queueBtn = screen.getByRole('button', { name: '队列打印' }) as HTMLButtonElement;

    expect(batchBtn.getAttribute('aria-pressed')).toBe('true');
    expect(queueBtn.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('.queue-sets-stepper')).toBeNull();
    expect(screen.queryByText('队列套数')).toBeNull();
  });

  it('点击模式分段按钮触发 onPrintModeChange，且当前模式重复点击不触发', () => {
    const onPrintModeChange = vi.fn();
    renderQueue({ printMode: 'batch', onPrintModeChange });

    fireEvent.click(screen.getByRole('button', { name: '批量打印' }));
    expect(onPrintModeChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '队列打印' }));
    expect(onPrintModeChange).toHaveBeenCalledWith('queue');
  });

  it('队列模式下显示套数步进与说明，按当前值步进并回调', () => {
    const onQueueSetsChange = vi.fn();
    const onPrintModeChange = vi.fn();
    const { container } = renderQueue({
      printMode: 'queue',
      queueSets: 3,
      onQueueSetsChange,
      onPrintModeChange,
    });

    expect(container.querySelector('.queue-sets-stepper')).toBeTruthy();
    expect(screen.getByText('队列套数')).toBeTruthy();
    expect(screen.getByText('按队列顺序整套循环')).toBeTruthy();
    expect(screen.getByText('3 套')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '增加队列套数' }));
    expect(onQueueSetsChange).toHaveBeenLastCalledWith(4);
    fireEvent.click(screen.getByRole('button', { name: '减少队列套数' }));
    expect(onQueueSetsChange).toHaveBeenLastCalledWith(2);

    fireEvent.click(screen.getByRole('button', { name: '批量打印' }));
    expect(onPrintModeChange).toHaveBeenCalledWith('batch');
  });

  it('队列套数边界：1 套时减号禁用，999 套时加号禁用', () => {
    const { rerender } = renderQueue({ printMode: 'queue', queueSets: 1 });
    expect((screen.getByRole('button', { name: '减少队列套数' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '增加队列套数' }) as HTMLButtonElement).disabled).toBe(false);

    rerender(
      createElement(PrintQueue, {
        ...baseQueueProps(),
        printMode: 'queue',
        queueSets: 999,
      }),
    );
    expect((screen.getByRole('button', { name: '减少队列套数' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: '增加队列套数' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: '增加队列套数' }).getAttribute('title')).toContain('999');
  });

  it('打印进行中禁用模式切换与套数步进，并用 title 与 aria-disabled 说明锁定原因', () => {
    const { container } = renderQueue({ isPrinting: true, printMode: 'queue', queueSets: 2 });

    const batchBtn = screen.getByRole('button', { name: '批量打印' }) as HTMLButtonElement;
    const queueBtn = screen.getByRole('button', { name: '队列打印' }) as HTMLButtonElement;
    const plusBtn = screen.getByRole('button', { name: '增加队列套数' }) as HTMLButtonElement;
    const minusBtn = screen.getByRole('button', { name: '减少队列套数' }) as HTMLButtonElement;

    expect(batchBtn.disabled).toBe(true);
    expect(queueBtn.disabled).toBe(true);
    expect(batchBtn.getAttribute('title')).toBe('打印进行中，结束后可切换模式');
    expect(queueBtn.getAttribute('title')).toBe('打印进行中，结束后可切换模式');
    expect(plusBtn.disabled).toBe(true);
    expect(minusBtn.disabled).toBe(true);
    expect(plusBtn.getAttribute('title')).toContain('打印进行中');
    expect(minusBtn.getAttribute('title')).toContain('打印进行中');
    // 读屏可感知容器整体处于锁定状态
    expect(
      container.querySelector('.queue-sets-stepper')?.getAttribute('aria-disabled'),
    ).toBe('true');
    expect(
      container.querySelector('.queue-mode-segmented')?.getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('未打印时模式分段与套数步进容器不处于 aria-disabled 锁定态', () => {
    const { container } = renderQueue({ printMode: 'queue', queueSets: 2 });
    expect(
      container.querySelector('.queue-sets-stepper')?.getAttribute('aria-disabled'),
    ).toBe('false');
    expect(
      container.querySelector('.queue-mode-segmented')?.getAttribute('aria-disabled'),
    ).toBe('false');
    expect((screen.getByRole('button', { name: '队列打印' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('队列模式打印中显示套次与文件序号进度，活动行显示套次聚合状态，其余行保持自然文案', () => {
    const items: QueueItem[] = sampleItems.map((item, index) =>
      index === 0 ? { ...item, status: 'printing' } : item,
    );
    const { container } = renderQueue({
      items,
      isPrinting: true,
      printMode: 'queue',
      queueSets: 3,
      batchProgress: {
        completed: 3,
        total: 6,
        setIndex: 2,
        setTotal: 3,
        itemIndex: 1,
        itemTotal: 2,
        queueItemId: 'item-1',
      },
    });

    expect(container.querySelector('.queue-set-progress')?.textContent).toBe(
      '第 2/3 套 · 第 1/2 个文件',
    );
    expect(screen.getByText('打印中 (3/6)')).toBeTruthy();
    expect(screen.getByText('第 2/3 套打印中')).toBeTruthy();
    expect(screen.getAllByText('待打印').length).toBe(1);
  });

  it('队列模式进度缺失套次字段时安全退化，不渲染 undefined', () => {
    const items: QueueItem[] = sampleItems.map((item, index) =>
      index === 0 ? { ...item, status: 'printing' } : item,
    );
    const { container } = renderQueue({
      items,
      isPrinting: true,
      printMode: 'queue',
      batchProgress: { completed: 0, total: 6 },
    });

    expect(container.querySelector('.queue-set-progress')).toBeNull();
    expect(container.textContent).not.toContain('undefined');
    expect(screen.getByText('正在打印')).toBeTruthy();
  });

  it('批量模式打印中保持原有「打印中 (1/2)」文案且不显示队列套次进度', () => {
    const items: QueueItem[] = sampleItems.map((item, index) =>
      index === 0 ? { ...item, status: 'printing' } : item,
    );
    const { container } = renderQueue({
      items,
      isPrinting: true,
      printMode: 'batch',
      batchProgress: { completed: 1, total: 2 },
    });

    expect(container.querySelector('.queue-set-progress')).toBeNull();
    expect(container.querySelector('.queue-sets-stepper')).toBeNull();
    expect(screen.getByText('打印中 (1/2)')).toBeTruthy();
    expect(screen.getByText('正在打印')).toBeTruthy();
  });
});

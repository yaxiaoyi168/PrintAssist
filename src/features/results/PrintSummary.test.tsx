// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PrintSummary } from './PrintSummary';
import type { PrintJobSummary } from '../../domain/queueTypes';

afterEach(cleanup);

const successSummary: PrintJobSummary = {
  succeeded: 3,
  failed: 0,
  skipped: 0,
  results: [
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded' },
    { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'succeeded' },
    { queueItemId: '3', path: 'C:\\c.pdf', fileName: 'c.pdf', status: 'succeeded' },
  ],
};

const partialFailedSummary: PrintJobSummary = {
  succeeded: 1,
  failed: 2,
  skipped: 0,
  results: [
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded' },
    {
      queueItemId: '2',
      path: 'C:\\b.xlsx',
      fileName: 'b.xlsx',
      status: 'failed',
      message: 'Excel 转换超时',
    },
    {
      queueItemId: '3',
      path: 'C:\\c.docx',
      fileName: 'c.docx',
      status: 'failed',
      message: '打印机离线',
    },
  ],
};

const allFailedSummary: PrintJobSummary = {
  succeeded: 0,
  failed: 1,
  skipped: 0,
  results: [
    {
      queueItemId: '1',
      path: 'C:\\a.pdf',
      fileName: 'a.pdf',
      status: 'failed',
      message: '驱动拒绝作业',
    },
  ],
};

describe('PrintSummary 紧凑内联结果条', () => {
  it('全部成功时单行展示精简文案，省略 0 计数，支持重打、清空与关闭', () => {
    const onReprintSucceeded = vi.fn();
    const onClearCompleted = vi.fn();
    const onDismiss = vi.fn();
    const { container } = render(
      <PrintSummary
        summary={successSummary}
        onRetryFailed={vi.fn()}
        onReprintSucceeded={onReprintSucceeded}
        onClearCompleted={onClearCompleted}
        onDismiss={onDismiss}
      />,
    );

    expect(container.querySelector('.summary-bar-wrap.is-success')).toBeTruthy();
    expect(screen.getByText('本批打印完成')).toBeTruthy();
    expect(screen.getByText('共 3 份全部成功')).toBeTruthy();
    expect(screen.queryByText(/失败/)).toBeNull();
    expect(screen.queryByText(/跳过/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重新打印已成功项/ }));
    expect(onReprintSucceeded).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /清空列表/ }));
    expect(onClearCompleted).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭结果提示' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('部分失败时默认折叠失败明细，点击后展开，支持仅重试失败项', () => {
    const onRetryFailed = vi.fn();
    const { container } = render(
      <PrintSummary
        summary={partialFailedSummary}
        onRetryFailed={onRetryFailed}
        onClearCompleted={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(container.querySelector('.summary-bar-wrap.is-warning')).toBeTruthy();
    expect(screen.getByText('成功 1 份，失败 2 份')).toBeTruthy();
    // 默认折叠，不把下方表格挤出视口
    expect(screen.queryByText('Excel 转换超时')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /查看失败原因 \(2\)/ }));
    expect(screen.getByText('b.xlsx')).toBeTruthy();
    expect(screen.getByText('Excel 转换超时')).toBeTruthy();
    expect(screen.getByText('打印机离线')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /仅重试失败项/ }));
    expect(onRetryFailed).toHaveBeenCalledTimes(1);
  });

  it('部分成功时同样提供重新打印已成功项入口', () => {
    const onReprintSucceeded = vi.fn();
    render(
      <PrintSummary
        summary={partialFailedSummary}
        onRetryFailed={vi.fn()}
        onReprintSucceeded={onReprintSucceeded}
        onDismiss={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /重新打印已成功项/ }));
    expect(onReprintSucceeded).toHaveBeenCalledTimes(1);
  });

  it('全部失败时使用危险语义样式，不提供重新打印入口', () => {
    const onReprintSucceeded = vi.fn();
    const { container } = render(
      <PrintSummary
        summary={allFailedSummary}
        onRetryFailed={vi.fn()}
        onReprintSucceeded={onReprintSucceeded}
      />,
    );
    expect(container.querySelector('.summary-bar-wrap.is-danger')).toBeTruthy();
    expect(screen.getByText('成功 0 份，失败 1 份')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重新打印已成功项/ })).toBeNull();
  });

  it('summary 为 null 时不渲染', () => {
    const { container } = render(<PrintSummary summary={null} onRetryFailed={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});

const queueSuccessSummary: PrintJobSummary = {
  succeeded: 6,
  failed: 0,
  skipped: 0,
  printMode: 'queue',
  queueSets: 3,
  results: [
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded', setIndex: 1 },
    { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'succeeded', setIndex: 1 },
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded', setIndex: 2 },
    { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'succeeded', setIndex: 2 },
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded', setIndex: 3 },
    { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'succeeded', setIndex: 3 },
  ],
};

const queuePartialFailedSummary: PrintJobSummary = {
  succeeded: 5,
  failed: 1,
  skipped: 0,
  printMode: 'queue',
  queueSets: 3,
  results: [
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded', setIndex: 1 },
    { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'succeeded', setIndex: 1 },
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded', setIndex: 2 },
    {
      queueItemId: '2',
      path: 'C:\\b.pdf',
      fileName: 'b.pdf',
      status: 'failed',
      message: '打印机离线',
      setIndex: 2,
    },
    { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded', setIndex: 3 },
    { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'succeeded', setIndex: 3 },
  ],
};

describe('PrintSummary 队列打印模式适配', () => {
  it('队列模式全部成功时区分文案，展示套数 × 文件数与成功份数', () => {
    const { container } = render(
      <PrintSummary summary={queueSuccessSummary} onRetryFailed={vi.fn()} />,
    );

    expect(container.querySelector('.summary-bar-wrap.is-success')).toBeTruthy();
    expect(screen.getByText('队列打印完成')).toBeTruthy();
    expect(screen.getByText('3 套 × 2 文件，共 6 份全部成功')).toBeTruthy();
    expect(screen.queryByText('本批打印完成')).toBeNull();
  });

  it('队列模式部分失败时保留跳过计数，失败明细带失败套次', () => {
    const onRetryFailed = vi.fn();
    const { container } = render(
      <PrintSummary
        summary={queuePartialFailedSummary}
        onRetryFailed={onRetryFailed}
        onDismiss={vi.fn()}
      />,
    );

    expect(container.querySelector('.summary-bar-wrap.is-warning')).toBeTruthy();
    expect(screen.getByText('队列打印结束')).toBeTruthy();
    expect(screen.getByText('3 套 × 2 文件，成功 5 份，失败 1 份')).toBeTruthy();
    expect(screen.queryByText('b.pdf（第 2 套）')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /查看失败原因 \(1\)/ }));
    expect(screen.getByText('b.pdf（第 2 套）')).toBeTruthy();
    expect(screen.getByText('打印机离线')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /仅重试失败项/ }));
    expect(onRetryFailed).toHaveBeenCalledTimes(1);
  });

  it('队列模式部分成功且有跳过时标题为「队列打印部分完成」，保留成功与跳过计数', () => {
    render(
      <PrintSummary
        summary={{
          succeeded: 1,
          failed: 0,
          skipped: 1,
          printMode: 'queue',
          queueSets: 2,
          results: [
            {
              queueItemId: '1',
              path: 'C:\\a.pdf',
              fileName: 'a.pdf',
              status: 'succeeded',
              setIndex: 1,
            },
            {
              queueItemId: '1',
              path: 'C:\\a.pdf',
              fileName: 'a.pdf',
              status: 'skipped',
              setIndex: 2,
            },
          ],
        }}
        onRetryFailed={vi.fn()}
      />,
    );

    expect(screen.getByText('队列打印部分完成')).toBeTruthy();
    expect(screen.queryByText('队列打印完成')).toBeNull();
    expect(screen.getByText('2 套 × 1 文件，成功 1 份，跳过 1 份')).toBeTruthy();
  });

  it('批量模式部分成功且有跳过时仍使用旧文案「本批打印完成」', () => {
    render(
      <PrintSummary
        summary={{
          succeeded: 1,
          failed: 0,
          skipped: 1,
          results: [
            { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'succeeded' },
            { queueItemId: '2', path: 'C:\\b.pdf', fileName: 'b.pdf', status: 'skipped' },
          ],
        }}
        onRetryFailed={vi.fn()}
      />,
    );

    expect(screen.getByText('本批打印完成')).toBeTruthy();
    expect(screen.getByText('成功 1 份，跳过 1 份')).toBeTruthy();
  });

  it('队列模式全部停止时使用停止态文案并列出跳过份数', () => {
    render(
      <PrintSummary
        summary={{
          succeeded: 0,
          failed: 0,
          skipped: 3,
          printMode: 'queue',
          queueSets: 3,
          results: [
            { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'skipped', setIndex: 1 },
            { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'skipped', setIndex: 2 },
            { queueItemId: '1', path: 'C:\\a.pdf', fileName: 'a.pdf', status: 'skipped', setIndex: 3 },
          ],
        }}
        onRetryFailed={vi.fn()}
      />,
    );

    expect(screen.getByText('队列打印已停止')).toBeTruthy();
    expect(screen.getByText('3 套 × 1 文件，跳过 3 份')).toBeTruthy();
  });

  it('批量模式旧文案保持不变', () => {
    render(<PrintSummary summary={partialFailedSummary} onRetryFailed={vi.fn()} />);
    expect(screen.getByText('打印结束')).toBeTruthy();
    expect(screen.getByText('成功 1 份，失败 2 份')).toBeTruthy();
  });
});

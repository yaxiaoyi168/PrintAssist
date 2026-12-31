import {
  ArrowUpDown,
  ChevronDown,
  Loader2,
  Pause,
  Play,
  SlidersHorizontal,
  Square,
  Trash,
  Trash2,
} from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Popconfirm, Tooltip } from 'antd';
import {
  QUEUE_SETS_MAX,
  QUEUE_SETS_MIN,
  type PrintMode,
  type PrintProgress,
  type QueueItem,
} from '../../domain/queueTypes';
import { clampQueueSets } from '../../domain/printBatch';
import { SORT_FIELD_LABELS, type QueueSortField, type QueueSortRule } from '../../domain/queueSort';
import { resolveQueueTimeField, shouldShowQueueTimeColumn } from '../../domain/queueTimeColumn';
import type { BatchPageRangeRequest } from '../../domain/pageRange';
import { FloatingSelect } from '../../components/FloatingSelect';
import {
  buildPaperSourceChoices,
  calculateBatchMetrics,
  type FileSettingsOverride,
  type PrintSettings,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import { BatchSettingsPopover } from './BatchSettingsPopover';
import { PaperEcoBanner } from './PaperEcoBanner';
import { QueueCheckbox } from './QueueBadges';
import { QueueTable } from './QueueTable';
import { useBatchSettings } from './useBatchSettings';
import { useQueueDrag } from './useQueueDrag';
import { useQueueSelection } from './useQueueSelection';

/** 队列模式顶部进度文案：缺失套次/文件序号字段时安全退化，不展示 undefined。 */
function formatQueueSetProgress(progress: PrintProgress | null): string {
  if (!progress) return '';
  const parts: string[] = [];
  if (
    typeof progress.setIndex === 'number' &&
    progress.setIndex > 0 &&
    typeof progress.setTotal === 'number' &&
    progress.setTotal > 0
  ) {
    parts.push(`第 ${progress.setIndex}/${progress.setTotal} 套`);
  }
  if (
    typeof progress.itemIndex === 'number' &&
    progress.itemIndex > 0 &&
    typeof progress.itemTotal === 'number' &&
    progress.itemTotal > 0
  ) {
    parts.push(`第 ${progress.itemIndex}/${progress.itemTotal} 个文件`);
  }
  return parts.join(' · ');
}

const PRINT_MODE_OPTIONS: Array<{
  value: PrintMode;
  label: string;
  title: string;
}> = [
  {
    value: 'batch',
    label: '批量打印',
    title: '批量打印：按队列顺序逐个文件打印完各自份数，再打印下一个文件',
  },
  {
    value: 'queue',
    label: '队列打印',
    title: '队列打印：按队列顺序整套循环，每套内单文件仍按各自份数连续打印',
  },
];

export interface PrintQueueProps {
  items: QueueItem[];
  globalSettings: PrintSettings;
  isPrinting: boolean;
  /** 批次暂停中：按钮切换为「继续」，仍可停止。 */
  isPaused: boolean;
  /** 批次实时进度（已完成份数 / 本批总份数；队列模式附带套次与文件序号）。 */
  batchProgress?: PrintProgress | null;
  /** 打印模式：批量（默认）或队列整套循环。 */
  printMode?: PrintMode;
  /** 队列打印模式下的整套循环次数（1–999，仅内存）。 */
  queueSets?: number;
  onPrintModeChange?: (mode: PrintMode) => void;
  onQueueSetsChange?: (sets: number) => void;
  /** 批量页码探测转换进度文案（多份 Office 转换时展示）。 */
  batchRangeProgressText?: string | null;
  colorEnabled?: boolean;
  duplexEnabled?: boolean;
  printer?: SystemPrinter;
  /** 用户自填的纸盒纸型标注，按打印机隔离。 */
  paperSourceLabels?: PaperSourceLabelMap;
  onRemove: (id: string) => void;
  onBatchRemove: (ids: string[]) => void;
  onOpenSettings: (id: string) => void;
  /** 列表页快捷预览：只查看页面，不进入单文件设置抽屉。 */
  onPreview: (id: string) => void;
  onUpdateOverride: (id: string, override: FileSettingsOverride) => void;
  onBatchUpdateOverride: (ids: string[], patch: Partial<FileSettingsOverride>) => void;
  onApplyBatchPageRange: (ids: string[], request: BatchPageRangeRequest) => Promise<void>;
  onClearQueue: () => void;
  onStartPrint: () => void;
  onPausePrint: () => void;
  onResumePrint: () => void;
  onCancelPrint: () => void;
  sortRule: QueueSortRule | null;
  manualOrder: boolean;
  onApplySort: (rule: QueueSortRule) => void;
  onReorder: (id: string, toIndex: number) => void;
  printDisabled?: boolean;
  onPickFiles?: () => void;
  /** 打印完成后展示在工具栏下方、列表上方的紧凑结果条。 */
  summarySlot?: ReactNode;
}

export function PrintQueue({
  items,
  globalSettings,
  isPrinting,
  isPaused,
  batchProgress = null,
  printMode = 'batch',
  queueSets = 1,
  onPrintModeChange,
  onQueueSetsChange,
  batchRangeProgressText = null,
  colorEnabled = true,
  duplexEnabled = true,
  printer,
  paperSourceLabels = {},
  onRemove,
  onBatchRemove,
  onOpenSettings,
  onPreview,
  onUpdateOverride,
  onBatchUpdateOverride,
  onApplyBatchPageRange,
  onClearQueue,
  onStartPrint,
  onPausePrint,
  onResumePrint,
  onCancelPrint,
  sortRule,
  manualOrder,
  onApplySort,
  onReorder,
  printDisabled = false,
  onPickFiles,
  summarySlot,
}: PrintQueueProps) {
  const paperSourceChoices = buildPaperSourceChoices(printer, paperSourceLabels);

  const selection = useQueueSelection(items);
  const metrics = useMemo(
    () => calculateBatchMetrics(items, globalSettings, duplexEnabled),
    [items, globalSettings, duplexEnabled],
  );

  const batch = useBatchSettings({
    items,
    globalSettings,
    selectedItems: selection.selectedItems,
    targetIds: selection.targetIds,
    hasSelection: selection.hasSelection,
    onApplyBatchPageRange,
  });

  // ---- 排序规则与人工拖拽 ----
  const activeSortField: QueueSortField = sortRule?.field ?? 'name';
  const activeSortDirection = sortRule?.direction ?? 'asc';
  const sortDisabled = items.length === 0 || isPrinting;

  const applySort = (field: QueueSortField, direction: 'asc' | 'desc') => {
    onApplySort({ field, direction });
  };

  // 时间列按需出现：只在按时间排序时展开，按名称排序时折成零宽轨道，把宽度留给文件名
  const timeField = resolveQueueTimeField(sortRule);
  const showTimeColumn = shouldShowQueueTimeColumn(sortRule);

  const drag = useQueueDrag({ items, sortDisabled, onReorder });

  const progressBadgeText =
    batchProgress && batchProgress.total > 0
      ? ` (${batchProgress.completed}/${batchProgress.total})`
      : '';

  // ---- 打印模式与队列套数 ----
  const isQueueMode = printMode === 'queue';
  const safeQueueSets = clampQueueSets(queueSets);
  const modeSwitchLockedReason = isPrinting ? '打印进行中，结束后可切换模式' : undefined;
  const setsStepperLockedReason = isPrinting ? '打印进行中，结束后可调整队列套数' : undefined;
  const queueSetProgressText =
    isQueueMode && isPrinting ? formatQueueSetProgress(batchProgress) : '';
  const addDisabled = isPrinting || safeQueueSets >= QUEUE_SETS_MAX;
  const minusDisabled = isPrinting || safeQueueSets <= QUEUE_SETS_MIN;
  const addTitle =
    setsStepperLockedReason ??
    (safeQueueSets >= QUEUE_SETS_MAX
      ? `已达最大套数 ${QUEUE_SETS_MAX}`
      : `增加队列套数（最多 ${QUEUE_SETS_MAX} 套）`);
  const minusTitle =
    setsStepperLockedReason ??
    (safeQueueSets <= QUEUE_SETS_MIN
      ? `已达最小套数 ${QUEUE_SETS_MIN}`
      : `减少队列套数（最少 ${QUEUE_SETS_MIN} 套）`);

  return (
    <div className="main-workspace-inner">
      {/* 顶部工具条 */}
      <div className="action-toolbar">
        <div className="toolbar-left">
          <div className="batch-selection-box">
            <QueueCheckbox
              checked={selection.isAllSelected}
              indeterminate={selection.isIndeterminate}
              disabled={isPrinting || items.length === 0}
              ariaLabel="全选或取消全选队列文件"
              onToggle={(checked) => selection.handleToggleSelectAll(checked)}
            />
            <span className="selection-count-text">已选 {selection.validSelectedIds.size} 项</span>
          </div>

          <div className="batch-actions-group" ref={batch.batchMenuContainerRef}>
            <Tooltip
              title={
                selection.hasSelection
                  ? undefined
                  : '请先在下方列表勾选文件，再批量配置打印参数'
              }
            >
              <span>
                <button
                  type="button"
                  className={`btn-batch-trigger ${batch.batchMenuOpen ? 'active' : ''}`}
                  disabled={!selection.hasSelection || isPrinting}
                  onClick={() => batch.setBatchMenuOpen((prev) => !prev)}
                >
                  <SlidersHorizontal size={13} />
                  <span>
                    批量设置 {selection.hasSelection ? `(${selection.validSelectedIds.size})` : ''}
                  </span>
                  <ChevronDown
                    size={13}
                    className={`caret-down ${batch.batchMenuOpen ? 'open' : ''}`}
                  />
                </button>
              </span>
            </Tooltip>

            {batch.batchMenuOpen && (
              <BatchSettingsPopover
                items={items}
                targetIds={selection.targetIds}
                targetLabel={selection.targetLabel}
                colorEnabled={colorEnabled}
                duplexEnabled={duplexEnabled}
                printer={printer}
                paperSourceChoices={paperSourceChoices}
                batchRangeProgressText={batchRangeProgressText}
                batchCopies={batch.batchCopies}
                onBatchCopiesChange={batch.setBatchCopies}
                batchPageRangeMode={batch.batchPageRangeMode}
                onBatchPageRangeModeChange={batch.setBatchPageRangeMode}
                batchPageCount={batch.batchPageCount}
                onBatchPageCountChange={batch.setBatchPageCount}
                batchPageExpression={batch.batchPageExpression}
                onBatchPageExpressionChange={batch.setBatchPageExpression}
                batchPageApplying={batch.batchPageApplying}
                activeRangeOptionLabel={batch.activeRangeOptionLabel}
                sharedSelection={batch.sharedSelection}
                duplexTargetIds={batch.duplexTargetIds}
                excelTargetIds={batch.excelTargetIds}
                pptTargetIds={batch.pptTargetIds}
                onApplyBatchPageRange={batch.handleApplyBatchPageRange}
                onBatchUpdateOverride={onBatchUpdateOverride}
                onBatchRemoveConfirm={() => {
                  onBatchRemove(selection.targetIds);
                  selection.clearSelection();
                  batch.setBatchMenuOpen(false);
                }}
              />
            )}

            <Popconfirm
              title={`确定移除已勾选的 ${selection.targetIds.length} 个文件吗？`}
              disabled={!selection.hasSelection || isPrinting}
              okText="移除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => {
                onBatchRemove(selection.targetIds);
                selection.clearSelection();
              }}
            >
              <button
                type="button"
                className="btn-batch btn-batch-danger"
                disabled={!selection.hasSelection || isPrinting}
                aria-label="批量删除已选文件"
                title={
                  selection.hasSelection
                    ? `批量删除已选 ${selection.targetIds.length} 项`
                    : '请先勾选要删除的文件'
                }
              >
                <Trash2 size={13} />
              </button>
            </Popconfirm>
          </div>

          <div className="sort-controls">
            <ArrowUpDown size={13} className="sort-icon" />
            <FloatingSelect
              value={activeSortField}
              options={(Object.keys(SORT_FIELD_LABELS) as QueueSortField[]).map((field) => ({
                value: field,
                label: SORT_FIELD_LABELS[field],
              }))}
              onSelect={(nextField) =>
                applySort(nextField as QueueSortField, activeSortDirection)
              }
              ariaLabel="排序字段"
              triggerClassName="sort-field-trigger"
              triggerTitle="选择排序字段，切换后立即重排"
              menuClassName="sort-field-menu"
              optionClassName="sort-field-option"
              disabled={sortDisabled}
              triggerContent={
                <>
                  <span>{SORT_FIELD_LABELS[activeSortField]}</span>
                  <ChevronDown size={13} className="sort-field-chevron" />
                </>
              }
            />
            <button
              type="button"
              className="btn-sort-dir"
              disabled={sortDisabled}
              title="切换正序 / 反序，切换后立即重排"
              onClick={() =>
                applySort(
                  activeSortField,
                  activeSortDirection === 'asc' ? 'desc' : 'asc',
                )
              }
            >
              {activeSortDirection === 'asc' ? '↑ 正序' : '↓ 反序'}
            </button>
            {manualOrder && (
              <button
                type="button"
                className="btn-sort-apply"
                disabled={sortDisabled}
                title="放弃手动拖拽顺序，恢复按当前规则自动归位"
                onClick={() => applySort(activeSortField, activeSortDirection)}
              >
                恢复自动归位
              </button>
            )}
            {sortRule && (
              <span
                className={`sort-manual-hint ${manualOrder ? 'is-manual' : 'is-auto'}`}
                title={
                  manualOrder
                    ? '已手动调整顺序；点击「恢复自动归位」可重新按当前规则排序'
                    : '自动归位：新拖入文件按当前排序字段自动就位；拖拽行首手柄即切为手动顺序'
                }
              >
                {manualOrder ? '手动顺序' : '自动归位'}
              </span>
            )}
          </div>
        </div>

        <PaperEcoBanner metrics={metrics} />

        <div className="toolbar-right">
          {queueSetProgressText && (
            <span
              className="queue-set-progress"
              role="status"
              aria-live="polite"
              title="队列打印按套循环执行：每套依次打印全部文件"
            >
              {queueSetProgressText}
            </span>
          )}

          <div className="queue-mode-controls">
            <span className="queue-mode-seg-wrap" title={modeSwitchLockedReason}>
              <div
                className="setting-segmented queue-mode-segmented"
                role="group"
                aria-label="打印模式"
                aria-disabled={isPrinting}
              >
                {PRINT_MODE_OPTIONS.map((option) => {
                  const active = printMode === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      className={`seg-btn ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      disabled={isPrinting}
                      title={modeSwitchLockedReason ?? option.title}
                      onClick={() => {
                        if (isPrinting || active) return;
                        onPrintModeChange?.(option.value);
                      }}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </span>

            {isQueueMode && (
              <div className="queue-sets-group" title={setsStepperLockedReason}>
                <span
                  className="queue-sets-label"
                  title="队列整套循环的次数（1–999），仅保存在本次会话内存中，不落盘"
                >
                  队列套数
                </span>
                <div
                  className={`stepper-input queue-sets-stepper ${
                    isPrinting ? 'is-locked' : ''
                  }`}
                  aria-disabled={isPrinting}
                  title={
                    setsStepperLockedReason ??
                    '队列打印整套循环次数：总出纸 = 队列套数 × 单文件份数；仅保存在本次会话内存中'
                  }
                >
                  <button
                    type="button"
                    className="stepper-btn"
                    aria-label="减少队列套数"
                    disabled={minusDisabled}
                    title={minusTitle}
                    onClick={() => {
                      if (minusDisabled) return;
                      onQueueSetsChange?.(clampQueueSets(safeQueueSets - 1));
                    }}
                  >
                    -
                  </button>
                  <div
                    className="stepper-val"
                    role="status"
                    aria-live="polite"
                    aria-label={`当前队列套数 ${safeQueueSets} 套`}
                  >
                    {safeQueueSets} 套
                  </div>
                  <button
                    type="button"
                    className="stepper-btn"
                    aria-label="增加队列套数"
                    disabled={addDisabled}
                    title={addTitle}
                    onClick={() => {
                      if (addDisabled) return;
                      onQueueSetsChange?.(clampQueueSets(safeQueueSets + 1));
                    }}
                  >
                    +
                  </button>
                </div>
                <span
                  className="queue-mode-hint"
                  title="按队列顺序整套循环：每套依次打印全部文件，每套内单文件仍按各自份数连续打印；总出纸 = 队列套数 × 单文件份数"
                >
                  按队列顺序整套循环
                </span>
              </div>
            )}
          </div>

          <Popconfirm
            title={`确定清空当前队列中的 ${items.length} 个文件吗？`}
            description="清空后所有单文件独立设置也将一并移除。"
            disabled={isPrinting || items.length === 0}
            okText="确认清空"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => {
              onClearQueue();
              selection.clearSelection();
            }}
          >
            <button
              type="button"
              className="btn-ghost-danger"
              disabled={isPrinting || items.length === 0}
            >
              <Trash size={14} /> 清空
            </button>
          </Popconfirm>

          {isPrinting && (
            <button
              type="button"
              className="btn-toolbar-control"
              onClick={isPaused ? onResumePrint : onPausePrint}
            >
              {isPaused ? <Play size={14} /> : <Pause size={14} />}
              <span>{isPaused ? '继续' : '暂停'}</span>
            </button>
          )}
          {isPrinting && (
            <button
              type="button"
              className="btn-toolbar-stop"
              onClick={onCancelPrint}
            >
              <Square size={13} />
              <span>停止</span>
            </button>
          )}
          <button
            type="button"
            className="btn-primary-print"
            disabled={isPrinting || items.length === 0 || printDisabled}
            onClick={onStartPrint}
          >
            {isPrinting ? (
              <>
                {isPaused ? (
                  <Pause size={16} />
                ) : (
                  <Loader2 size={16} className="spin" />
                )}
                <span>
                  {isPaused ? `已暂停${progressBadgeText}` : `打印中${progressBadgeText}`}
                </span>
              </>
            ) : (
              <>
                <Play size={16} fill="currentColor" />
                <span>开始打印</span>
              </>
            )}
          </button>
        </div>
      </div>

      <QueueTable
        items={items}
        globalSettings={globalSettings}
        isPrinting={isPrinting}
        colorEnabled={colorEnabled}
        duplexEnabled={duplexEnabled}
        printer={printer}
        paperSourceLabels={paperSourceLabels}
        validSelectedIds={selection.validSelectedIds}
        showTimeColumn={showTimeColumn}
        timeField={timeField}
        sortDisabled={sortDisabled}
        dragListRef={drag.dragListRef}
        dragState={drag.dragState}
        dragPreview={drag.dragPreview}
        registerRowRef={drag.registerRowRef}
        onDragStart={drag.handleDragStart}
        onDragMove={drag.handleDragMove}
        onDragEnd={drag.handleDragEnd}
        onToggleItem={selection.handleToggleItem}
        onRemove={onRemove}
        onOpenSettings={onOpenSettings}
        onPreview={onPreview}
        onUpdateOverride={onUpdateOverride}
        onPickFiles={onPickFiles}
        summarySlot={summarySlot}
        printMode={printMode}
        batchProgress={batchProgress}
      />
    </div>
  );
}

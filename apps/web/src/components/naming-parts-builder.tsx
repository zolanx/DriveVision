"use client";

import {
  buildNamingStem,
  EPISODE_PADDING_FIELDS,
  NAMING_FIELDS,
  type EpisodePaddingField,
  type NamingField,
  type NamingPart,
  type NamingSeparator,
  type NamingValues
} from "@drivevision/core/naming";
import {
  Check,
  GripVertical,
  Plus,
  X
} from "lucide-react";
import { useState, type DragEvent } from "react";

interface NamingFieldDefinition {
  label: string;
  description: string;
  sample: string;
}

const namingFieldDefinitions: Record<NamingField, NamingFieldDefinition> = {
  titleZh: {
    label: "中文名称",
    description: "当前元数据源的中文本地化标题",
    sample: "示例剧集"
  },
  titleEn: {
    label: "英文名称",
    description: "当前元数据源的原始或英文标题",
    sample: "Sample Show"
  },
  year: {
    label: "年份",
    description: "首播或上映年份",
    sample: "2026"
  },
  season: {
    label: "季数",
    description: "季数编号",
    sample: "S01"
  },
  episodeE: {
    label: "E集数",
    description: "E + 集数编号",
    sample: "E01"
  },
  episodeNumber: {
    label: "数字集数",
    description: "01",
    sample: "01"
  },
  episodeZh: {
    label: "中文集数",
    description: "第 X 集，数字两侧留空格",
    sample: "第 01 集"
  },
  resolution: {
    label: "分辨率",
    description: "从视频文件名识别",
    sample: "1080p"
  },
  source: {
    label: "来源",
    description: "从视频文件名识别",
    sample: "WEB-DL"
  },
  videoCodec: {
    label: "视频编码",
    description: "从视频文件名识别",
    sample: "H264"
  },
  audioCodec: {
    label: "音频编码",
    description: "从视频文件名识别",
    sample: "AAC"
  }
};

const separatorOptions: Array<{
  value: NamingSeparator;
  label: string;
  description: string;
}> = [
  { value: ".", label: "句点", description: "." },
  { value: "-", label: "连字符", description: "-" },
  { value: " ", label: "空格", description: "空格" }
];

const episodePaddingFieldLabels: Record<EpisodePaddingField, string> = {
  episodeE: "E集数",
  episodeNumber: "数字集数",
  episodeZh: "中文集数"
};

const episodePaddingFieldOptions = EPISODE_PADDING_FIELDS.map((value) => ({
  value,
  label: episodePaddingFieldLabels[value]
}));

const defaultSampleValues: NamingValues = {
  titleZh: "示例剧集",
  titleEn: "Sample Show",
  year: 2026,
  seasonNumber: 1,
  episodeNumber: 1,
  resolution: "1080p",
  source: "WEB-DL",
  videoCodec: "H264",
  audioCodec: "AAC"
};

function namingFieldSample(
  field: NamingField,
  episodePadding: 2 | 3,
  episodePaddingFields: EpisodePaddingField[],
  values: NamingValues
): string {
  const episode = episodePaddingFields.includes(field as EpisodePaddingField)
    ? String(1).padStart(episodePadding, "0")
    : "1";
  switch (field) {
    case "titleZh":
      return values.titleZh ?? namingFieldDefinitions.titleZh.sample;
    case "titleEn":
      return values.titleEn ?? namingFieldDefinitions.titleEn.sample;
    case "year":
      return values.year ? String(values.year) : namingFieldDefinitions.year.sample;
    case "season":
      return typeof values.seasonNumber === "number"
        ? `S${String(values.seasonNumber).padStart(2, "0")}`
        : "S01";
    case "episodeE":
      return `E${episode}`;
    case "episodeNumber":
      return episode;
    case "episodeZh":
      return `第 ${episode} 集`;
    case "resolution":
      return values.resolution ?? namingFieldDefinitions.resolution.sample;
    case "source":
      return values.source ?? namingFieldDefinitions.source.sample;
    case "videoCodec":
      return values.videoCodec ?? namingFieldDefinitions.videoCodec.sample;
    case "audioCodec":
      return values.audioCodec ?? namingFieldDefinitions.audioCodec.sample;
  }
}

export function NamingPartsBuilder({
  values,
  episodePadding,
  episodePaddingFields,
  onChange,
  onEpisodePaddingChange,
  onEpisodePaddingFieldsChange,
  fields = NAMING_FIELDS,
  showEpisodePadding = true,
  sampleValues = defaultSampleValues,
  ariaLabelledBy,
  ariaDescribedBy
}: {
  values: NamingPart[];
  episodePadding: 2 | 3;
  episodePaddingFields: EpisodePaddingField[];
  onChange: (values: NamingPart[]) => void;
  onEpisodePaddingChange: (value: 2 | 3) => void;
  onEpisodePaddingFieldsChange: (value: EpisodePaddingField[]) => void;
  fields?: readonly NamingField[];
  showEpisodePadding?: boolean;
  sampleValues?: NamingValues;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
}) {
  const addedFields = new Set(
    values
      .filter((part): part is Extract<NamingPart, { type: "field" }> => part.type === "field")
      .map((part) => part.value)
  );
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const fieldOptions = fields.map((value) => ({
    value,
    ...namingFieldDefinitions[value]
  }));
  const preview = buildNamingStem(values, {
    ...sampleValues,
    episodePadding,
    episodePaddingFields
  });

  function addField(value: NamingField) {
    if (addedFields.has(value)) {
      return;
    }
    onChange([...values, { type: "field", value }]);
  }

  function addSeparator(value: NamingSeparator) {
    onChange([...values, { type: "separator", value }]);
  }

  function reorder(fromIndex: number, toIndex: number) {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= values.length ||
      toIndex >= values.length
    ) {
      return;
    }
    const next = [...values];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) {
      return;
    }
    next.splice(toIndex, 0, moved);
    onChange(next);
  }

  function remove(index: number) {
    onChange(values.filter((_part, partIndex) => partIndex !== index));
  }

  function startDragging(event: DragEvent<HTMLDivElement>, index: number) {
    setDraggedIndex(index);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
  }

  function dragOver(event: DragEvent<HTMLDivElement>, index: number) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetIndex !== index) {
      setDropTargetIndex(index);
    }
  }

  function drop(event: DragEvent<HTMLDivElement>, index: number) {
    event.preventDefault();
    const rawIndex = draggedIndex ?? Number(event.dataTransfer.getData("text/plain"));
    if (Number.isInteger(rawIndex)) {
      reorder(rawIndex, index);
    }
    setDraggedIndex(null);
    setDropTargetIndex(null);
  }

  function stopDragging() {
    setDraggedIndex(null);
    setDropTargetIndex(null);
  }

  function togglePaddingField(field: EpisodePaddingField) {
    onEpisodePaddingFieldsChange(
      episodePaddingFields.includes(field)
        ? episodePaddingFields.filter((item) => item !== field)
        : [...episodePaddingFields, field]
    );
  }

  return (
    <div
      className="naming-builder"
      role="group"
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
    >
      <div className="naming-preview" aria-live="polite">
        <code>{preview ? `${preview}.mkv` : "至少添加一个有值的元数据后显示"}</code>
      </div>

      <div className="naming-sequence-head">
        <div>
          <strong>文件名顺序</strong>
        </div>
      </div>

      {values.length > 0 ? (
          <div className="naming-tag-list" role="list" aria-label="文件名片段顺序">
            {values.map((part, index) => {
              const label =
                  part.type === "separator"
                      ? part.value === " "
                          ? "空格"
                          : part.value
                      : namingFieldDefinitions[part.value].label;
              const accessibleLabel =
                  part.type === "separator" ? `${label}分隔符` : label;
              return (
                  <div
                      className={`naming-tag${
                          part.type === "separator" ? " is-separator" : ""
                      }${draggedIndex === index ? " is-dragging" : ""}${
                          dropTargetIndex === index && draggedIndex !== index
                              ? " is-drop-target"
                              : ""
                      }`}
                      role="listitem"
                      draggable
                      aria-label={`${accessibleLabel}，第 ${index + 1} 项`}
                      aria-roledescription="可拖动标签"
                      key={
                        part.type === "separator"
                            ? `separator-${index}`
                            : `field-${part.value}`
                      }
                      onDragStart={(event) => startDragging(event, index)}
                      onDragOver={(event) => dragOver(event, index)}
                      onDrop={(event) => drop(event, index)}
                      onDragEnd={stopDragging}
                  >
                    <GripVertical
                        className="naming-tag-handle"
                        size={13}
                        aria-hidden="true"
                    />
                    {part.type === "separator" ? (
                        <code className="naming-tag-separator">{label}</code>
                    ) : (
                        <span className="naming-tag-label">{label}</span>
                    )}
                    <button
                        type="button"
                        className="naming-tag-remove"
                        draggable={false}
                        aria-label={`删除${accessibleLabel}`}
                        onClick={() => remove(index)}
                    >
                      <X size={12} strokeWidth={2.4} />
                    </button>
                  </div>
              );
            })}
          </div>
      ) : (
          <div className="naming-empty">从上方添加元数据和分隔符。</div>
      )}

      <div className="naming-add-card">
        <div className="naming-add-group">
          <div className="naming-add-head">
            <strong className="naming-add-title">添加元数据</strong>
            <span>每项最多添加一次</span>
          </div>
          <div className="naming-add-grid">
            {fieldOptions.map((option) => {
              const added = addedFields.has(option.value);
              return (
                <button
                  type="button"
                  className={`naming-add-button${added ? " is-added" : ""}`}
                  key={option.value}
                  disabled={added}
                  title={added ? `${option.label}已添加` : `添加${option.label}`}
                  onClick={() => addField(option.value)}
                >
                  <span className="naming-add-icon" aria-hidden="true">
                    {added ? <Check size={12} strokeWidth={2.8} /> : <Plus size={12} />}
                  </span>
                  <span className="naming-add-copy">
                    <span>{option.label}</span>
                    <small>
                      {namingFieldSample(
                        option.value,
                        episodePadding,
                        episodePaddingFields,
                        sampleValues
                      )}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="naming-add-group naming-add-separator-group">
          <div className="naming-add-head">
            <strong className="naming-add-title">添加分隔符</strong>
            <span>可以重复添加</span>
          </div>
          <div className="naming-separator-options">
            {separatorOptions.map((option) => (
              <button
                type="button"
                className="naming-add-button naming-separator-button"
                key={`${option.value}-${option.label}`}
                aria-label={`添加${option.label}分隔符`}
                onClick={() => addSeparator(option.value)}
              >
                <span className="naming-add-icon" aria-hidden="true">
                  <Plus size={12} />
                </span>
                <span className="naming-add-copy">
                  <span>{option.label}</span>
                  <small>{option.description}</small>
                </span>
              </button>
            ))}
          </div>
        </div>

        {showEpisodePadding ? (
          <div className="naming-add-group naming-padding-group">
            <div className="naming-add-head">
              <strong className="naming-add-title">集数补零</strong>
            </div>
            <div className="naming-padding-controls">
              <div
                className="naming-padding-options"
                role="group"
                aria-label="集数补零位数"
              >
                {[2, 3].map((padding) => (
                  <button
                    type="button"
                    className={`naming-padding-button${
                      episodePadding === padding ? " is-active" : ""
                    }`}
                    key={padding}
                    aria-pressed={episodePadding === padding}
                    onClick={() => onEpisodePaddingChange(padding as 2 | 3)}
                  >
                    {padding} 位
                  </button>
                ))}
              </div>
              <div
                className="naming-padding-fields"
                role="group"
                aria-label="需要补零的元数据"
              >
                {episodePaddingFieldOptions.map((option) => {
                  const active = episodePaddingFields.includes(option.value);
                  return (
                    <button
                      type="button"
                      className={`naming-padding-field${active ? " is-active" : ""}`}
                      key={option.value}
                      aria-pressed={active}
                      onClick={() => togglePaddingField(option.value)}
                    >
                      {active ? <Check size={11} strokeWidth={2.8} /> : null}
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </div>

    </div>
  );
}

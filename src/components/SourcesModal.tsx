import { useEffect, useState } from "react";
import { Plus, Save, Trash2, X } from "lucide-react";
import { loadCustomSources, saveCustomSources } from "../api/tauri";
import type { CustomSourceConfig } from "../types/anime";

interface SourcesModalProps {
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function SourcesModal({ onClose, onSaved }: SourcesModalProps) {
  const [sources, setSources] = useState<CustomSourceConfig[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadCustomSources()
      .then(setSources)
      .catch((e) => setError(String(e)));
  }, []);

  function addRow() {
    setSources((prev) => [
      ...prev,
      {
        id: `custom-${prev.length + 1}`,
        name: "Новый источник",
        baseUrl: "http://127.0.0.1:8787/api",
        enabled: true,
        headers: {},
      },
    ]);
  }

  function updateRow(index: number, patch: Partial<CustomSourceConfig>) {
    setSources((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item))
    );
  }

  function removeRow(index: number) {
    setSources((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const activeCount = await saveCustomSources(sources);
      onSaved(`Сохранено источников: ${sources.length} (активных: ${activeCount})`);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Пользовательские источники озвучек"
    >
      <div className="flex w-full max-w-2xl flex-col rounded-lg border border-line bg-surface shadow-md">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              Пользовательские источники (sources.json)
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              AniLibria подключена по умолчанию. Здесь можно добавить свой локальный
              или внешний JSON-мост озвучек.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            className="rounded p-1 text-muted hover:bg-elevated hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto p-5">
          {error && (
            <div className="rounded-md border border-rosewarn/50 bg-rosewarn/10 px-3 py-2 text-xs text-rosewarn">
              {error}
            </div>
          )}

          {sources.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-xs text-muted">
              Дополнительные источники не заданы. Нажмите «Добавить источник», чтобы
              подключить собственный JSON API.
            </p>
          ) : (
            sources.map((src, index) => (
              <div
                key={index}
                className="grid grid-cols-12 items-center gap-2 rounded-lg border border-line bg-canvas/60 p-3"
              >
                <input
                  type="text"
                  value={src.id}
                  onChange={(e) => updateRow(index, { id: e.target.value })}
                  placeholder="id"
                  className="col-span-3 rounded border border-line bg-elevated px-2.5 py-1.5 text-xs text-ink focus:border-gold focus:outline-none"
                />
                <input
                  type="text"
                  value={src.name}
                  onChange={(e) => updateRow(index, { name: e.target.value })}
                  placeholder="Название студии / моста"
                  className="col-span-3 rounded border border-line bg-elevated px-2.5 py-1.5 text-xs text-ink focus:border-gold focus:outline-none"
                />
                <input
                  type="url"
                  value={src.baseUrl}
                  onChange={(e) => updateRow(index, { baseUrl: e.target.value })}
                  placeholder="https://..."
                  className="col-span-4 rounded border border-line bg-elevated px-2.5 py-1.5 text-xs text-ink focus:border-gold focus:outline-none"
                />
                <label className="col-span-1 flex items-center justify-center">
                  <input
                    type="checkbox"
                    checked={src.enabled}
                    onChange={(e) =>
                      updateRow(index, { enabled: e.target.checked })
                    }
                    className="h-4 w-4 accent-gold"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => removeRow(index)}
                  aria-label="Удалить источник"
                  className="col-span-1 flex justify-center rounded p-1 text-muted hover:text-rosewarn"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))
          )}

          <button
            type="button"
            onClick={addRow}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-elevated px-3 py-1.5 text-xs text-ink transition-colors hover:border-gold"
          >
            <Plus size={14} />
            <span>Добавить источник</span>
          </button>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-muted hover:text-ink"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-md bg-gold px-4 py-1.5 text-xs font-semibold text-canvas transition-colors hover:bg-gold-dim disabled:opacity-50"
          >
            <Save size={14} />
            <span>{saving ? "Сохранение..." : "Сохранить"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

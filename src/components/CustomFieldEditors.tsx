/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Calculator,
  Eraser,
  Undo2,
  Redo2,
  MapPin,
  UserRound,
  Star,
  Plus,
  X,
  Check,
  AlertCircle,
} from 'lucide-react';
import { MediaAsset } from './MediaPickers';
import { evaluateCalculatorExpression, formatDuration } from '../utils/safeFormula';

export function CalculatorModal({
  initialValue,
  isInteger,
  onUseValue,
  onClose,
}: {
  initialValue: string;
  isInteger?: boolean;
  onUseValue: (value: string) => void;
  onClose: () => void;
}) {
  const [expr, setExpr] = useState(initialValue || '');
  const [err, setErr] = useState<string | null>(null);
  const preview = evaluateCalculatorExpression(expr);

  const append = (tok: string) => {
    setErr(null);
    setExpr((prev) => prev + tok);
  };

  const applyResult = () => {
    const res = evaluateCalculatorExpression(expr);
    if (res.error || res.value === null) {
      setErr(res.error || 'Enter an expression first.');
      return;
    }
    const finalNum = isInteger ? Math.round(res.value) : res.value;
    onUseValue(String(finalNum));
    onClose();
  };

  const keys = [
    ['7', '8', '9', '/'],
    ['4', '5', '6', '*'],
    ['1', '2', '3', '-'],
    ['0', '.', '(', '+'],
    [')', '%', 'C', '⌫'],
  ];

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Number calculator"
    >
      <div className="bg-white border border-[#e1ded7] rounded-md shadow-xl w-full max-w-xs p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
            <Calculator className="w-3.5 h-3.5 text-[#2c4c86]" />
            Number Calculator
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[#f0eee8] text-[#5b6270] cursor-pointer"
            aria-label="Close calculator"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <input
          type="text"
          value={expr}
          onChange={(e) => {
            setErr(null);
            setExpr(e.target.value);
          }}
          placeholder="e.g., (12.5 * 4) + 8"
          className="w-full px-2.5 py-2 text-sm font-mono border border-[#cbc6bc] rounded text-right"
          aria-label="Calculator expression"
        />

        <div className="text-right text-xs font-mono text-[#5b6270] min-h-[18px]">
          {err ? (
            <span className="text-[#9e2f2f]">{err}</span>
          ) : preview.value !== null ? (
            <span>= {isInteger ? Math.round(preview.value) : preview.value}</span>
          ) : preview.error ? (
            <span className="text-[#945d06]">{preview.error}</span>
          ) : null}
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {keys.flat().map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                if (k === 'C') {
                  setExpr('');
                  setErr(null);
                } else if (k === '⌫') {
                  setExpr((p) => p.slice(0, -1));
                } else {
                  append(k);
                }
              }}
              className={`py-2 rounded border text-xs font-mono font-medium cursor-pointer ${
                '/*-+%'.includes(k)
                  ? 'bg-[#eaf0fa] border-[#c4d3ec] text-[#2c4c86] hover:bg-[#dce7f7]'
                  : k === 'C'
                    ? 'bg-[#fbeaea] border-[#e4b5b5] text-[#9e2f2f] hover:bg-[#f7dcdc]'
                    : 'bg-[#fcfbf9] border-[#e1ded7] hover:bg-[#f0eee8]'
              }`}
            >
              {k}
            </button>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1.5 rounded border border-[#cbc6bc] text-xs cursor-pointer hover:bg-[#f0eee8]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={applyResult}
            className="px-3 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white text-xs font-medium cursor-pointer"
          >
            Use Result
          </button>
        </div>
      </div>
    </div>
  );
}

export function SignaturePadField({
  value,
  onChange,
  disabled,
}: {
  value: MediaAsset | null;
  onChange: (next: MediaAsset | null) => void;
  disabled?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [hasStroke, setHasStroke] = useState(Boolean(value?.dataUrl));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (value?.dataUrl) {
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setHasStroke(true);
      };
      img.src = value.dataUrl;
    }
    // Load once when mounted for this field
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const commitSnapshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    const approxBytes = Math.round((dataUrl.length * 3) / 4);
    onChange({
      __media__: true,
      kind: 'camera',
      name: `signature_${Date.now()}.png`,
      mime: 'image/png',
      size: approxBytes,
      dataUrl,
    });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    setUndoStack((s) => [...s.slice(-15), canvas.toDataURL('image/png')]);
    setRedoStack([]);
    drawingRef.current = true;
    canvas.setPointerCapture(e.pointerId);
    const pt = getPoint(e);
    ctx.strokeStyle = '#181c23';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || disabled) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!ctx || !canvas) return;
    const pt = getPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    setHasStroke(true);
  };

  const onPointerUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    commitSnapshot();
  };

  const restoreDataUrl = (url: string) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const img = new Image();
    img.onload = () => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const approxBytes = Math.round((url.length * 3) / 4);
      onChange({
        __media__: true,
        kind: 'camera',
        name: `signature_${Date.now()}.png`,
        mime: 'image/png',
        size: approxBytes,
        dataUrl: url,
      });
    };
    img.src = url;
  };

  const handleUndo = () => {
    const canvas = canvasRef.current;
    if (!canvas || undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, canvas.toDataURL('image/png')]);
    setUndoStack((u) => u.slice(0, -1));
    restoreDataUrl(prev);
  };

  const handleRedo = () => {
    const canvas = canvasRef.current;
    if (!canvas || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, canvas.toDataURL('image/png')]);
    setRedoStack((r) => r.slice(0, -1));
    restoreDataUrl(next);
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    setUndoStack((u) => [...u.slice(-15), canvas.toDataURL('image/png')]);
    setRedoStack([]);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
    onChange(null);
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <canvas
        ref={canvasRef}
        width={480}
        height={160}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        className={`w-full max-w-[480px] h-[140px] border border-[#cbc6bc] rounded bg-white touch-none ${
          disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-crosshair'
        }`}
        aria-label="Signature drawing canvas"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            onClick={handleUndo}
            className="px-2 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <Undo2 className="w-3 h-3" />
            Undo
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            onClick={handleRedo}
            className="px-2 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <Redo2 className="w-3 h-3" />
            Redo
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={handleClear}
            className="px-2 py-1 rounded border border-[#d6a4a4] bg-white hover:bg-[#fbeaea] text-[#9e2f2f] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <Eraser className="w-3 h-3" />
            Clear
          </button>
        </div>
        <span className="text-[11px] text-[#5b6270]">
          {hasStroke ? 'Saved as PNG image reference' : 'Sign or draw with mouse or touch'}
        </span>
      </div>
    </div>
  );
}

export function DurationField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (nextSeconds: string) => void;
  disabled?: boolean;
}) {
  const num = value.trim() !== '' && Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  const h = Math.floor(num / 3600);
  const m = Math.floor((num % 3600) / 60);
  const s = num % 60;

  const update = (nh: number, nm: number, ns: number) => {
    const total = Math.max(0, nh) * 3600 + Math.max(0, nm) * 60 + Math.max(0, ns);
    onChange(String(total));
  };

  return (
    <div className="space-y-1">
      <div className="grid grid-cols-3 gap-2">
        <label className="text-[11px] text-[#5b6270]">
          Hours
          <input
            type="number"
            min={0}
            disabled={disabled}
            value={value === '' ? '' : h}
            onChange={(e) => update(parseInt(e.target.value || '0', 10) || 0, m, s)}
            className="mt-0.5 w-full px-2 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
          />
        </label>
        <label className="text-[11px] text-[#5b6270]">
          Minutes
          <input
            type="number"
            min={0}
            max={59}
            disabled={disabled}
            value={value === '' ? '' : m}
            onChange={(e) => update(h, parseInt(e.target.value || '0', 10) || 0, s)}
            className="mt-0.5 w-full px-2 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
          />
        </label>
        <label className="text-[11px] text-[#5b6270]">
          Seconds
          <input
            type="number"
            min={0}
            max={59}
            disabled={disabled}
            value={value === '' ? '' : s}
            onChange={(e) => update(h, m, parseInt(e.target.value || '0', 10) || 0)}
            className="mt-0.5 w-full px-2 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
          />
        </label>
      </div>
      {value !== '' && (
        <div className="text-[11px] font-mono text-[#5b6270]">
          Display: {formatDuration(num)} ({num} s stored in SQLite INTEGER)
        </div>
      )}
    </div>
  );
}

export function RatingField({
  value,
  onChange,
  min = 1,
  max = 5,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  min?: number;
  max?: number;
  disabled?: boolean;
}) {
  const current = value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const starCount = Math.min(10, Math.max(1, Math.round(max - min + 1)));
  const useStars = min >= 0 && max <= 10 && Number.isInteger(min) && Number.isInteger(max);

  if (!useStars) {
    return (
      <input
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-2.5 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
      />
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {Array.from({ length: starCount }, (_, i) => {
        const val = min + i;
        const active = current !== null && val <= current;
        return (
          <button
            key={val}
            type="button"
            disabled={disabled}
            onClick={() => onChange(String(val))}
            aria-label={`Rate ${val} out of ${max}`}
            className={`p-1 rounded cursor-pointer disabled:opacity-40 ${
              active ? 'text-[#c98a10]' : 'text-[#cbc6bc] hover:text-[#9c8c68]'
            }`}
          >
            <Star className="w-5 h-5" fill={active ? 'currentColor' : 'none'} />
          </button>
        );
      })}
      <span className="ml-2 text-xs font-mono text-[#5b6270]">
        {current !== null ? `${current} / ${max}` : 'Unrated'}
      </span>
    </div>
  );
}

export function MultiSelectField({
  value,
  choices,
  onChange,
  disabled,
}: {
  value: string;
  choices: string[];
  onChange: (nextJson: string) => void;
  disabled?: boolean;
}) {
  const [customTag, setCustomTag] = useState('');
  let selected: string[] = [];
  if (value.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) selected = parsed.map((x) => String(x));
    } catch {
      selected = [];
    }
  } else if (value.trim()) {
    selected = value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const toggle = (item: string) => {
    const next = selected.includes(item)
      ? selected.filter((x) => x !== item)
      : [...selected, item];
    onChange(next.length ? JSON.stringify(next) : '');
  };

  const addCustom = () => {
    const clean = customTag.trim();
    if (!clean) return;
    if (!selected.includes(clean)) {
      onChange(JSON.stringify([...selected, clean]));
    }
    setCustomTag('');
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      {choices.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {choices.map((ch) => {
            const active = selected.includes(ch);
            return (
              <button
                key={ch}
                type="button"
                disabled={disabled}
                onClick={() => toggle(ch)}
                className={`px-2 py-1 rounded text-xs border cursor-pointer disabled:opacity-40 ${
                  active
                    ? 'bg-[#2c4c86] border-[#2c4c86] text-white'
                    : 'bg-white border-[#cbc6bc] text-[#181c23] hover:bg-[#f0eee8]'
                }`}
              >
                {ch}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex gap-1.5">
        <input
          type="text"
          disabled={disabled}
          value={customTag}
          onChange={(e) => setCustomTag(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addCustom();
            }
          }}
          placeholder="Add tag..."
          className="flex-1 px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
        />
        <button
          type="button"
          disabled={disabled}
          onClick={addCustom}
          className="px-2.5 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs inline-flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          Add
        </button>
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {selected.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#eaf0fa] text-[#2c4c86] text-[11px] font-medium"
            >
              {tag}
              {!disabled && (
                <button
                  type="button"
                  onClick={() => toggle(tag)}
                  aria-label={`Remove ${tag}`}
                  className="hover:text-[#9e2f2f] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function AddressField({
  value,
  mode = 'multiline',
  onChange,
  disabled,
}: {
  value: string;
  mode?: 'multiline' | 'structured';
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  if (mode !== 'structured') {
    return (
      <textarea
        rows={3}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Street address&#10;City, State / Province, Postal code&#10;Country"
        className="w-full px-2.5 py-1.5 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
      />
    );
  }

  let parsed: Record<string, string> = {};
  try {
    if (value.trim().startsWith('{')) parsed = JSON.parse(value);
  } catch {
    parsed = {};
  }

  const update = (key: string, val: string) => {
    const next = { ...parsed, [key]: val };
    const hasAny = Object.values(next).some((v) => String(v || '').trim() !== '');
    onChange(hasAny ? JSON.stringify(next) : '');
  };

  return (
    <div className="grid sm:grid-cols-2 gap-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <input
        type="text"
        disabled={disabled}
        value={parsed.street || ''}
        onChange={(e) => update('street', e.target.value)}
        placeholder="Street"
        className="sm:col-span-2 px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
      />
      <input
        type="text"
        disabled={disabled}
        value={parsed.city || ''}
        onChange={(e) => update('city', e.target.value)}
        placeholder="City"
        className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
      />
      <input
        type="text"
        disabled={disabled}
        value={parsed.state || ''}
        onChange={(e) => update('state', e.target.value)}
        placeholder="State / Region"
        className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
      />
      <input
        type="text"
        disabled={disabled}
        value={parsed.postal_code || ''}
        onChange={(e) => update('postal_code', e.target.value)}
        placeholder="Postal code"
        className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
      />
      <input
        type="text"
        disabled={disabled}
        value={parsed.country || ''}
        onChange={(e) => update('country', e.target.value)}
        placeholder="Country"
        className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
      />
    </div>
  );
}

export function ContactField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (nextJson: string) => void;
  disabled?: boolean;
}) {
  const [status, setStatus] = useState<string | null>(null);
  let parsed: Record<string, string> = {};
  try {
    if (value.trim().startsWith('{')) parsed = JSON.parse(value);
  } catch {
    parsed = {};
  }

  const update = (key: string, val: string) => {
    const next = { ...parsed, [key]: val };
    const hasAny = Object.values(next).some((v) => String(v || '').trim() !== '');
    onChange(hasAny ? JSON.stringify(next) : '');
  };

  const pickContact = async () => {
    setStatus(null);
    const nav = navigator as Navigator & {
      contacts?: {
        select?: (props: string[], opts?: { multiple?: boolean }) => Promise<Array<Record<string, string[]>>>;
      };
    };
    if (!nav.contacts || !nav.contacts.select) {
      setStatus('Browser Contact Picker is not available on this device. Use manual entry below.');
      return;
    }
    try {
      const results = await nav.contacts.select(['name', 'email', 'tel'], { multiple: false });
      const first = results?.[0];
      if (!first) return;
      onChange(
        JSON.stringify({
          name: first.name?.[0] || parsed.name || '',
          email: first.email?.[0] || parsed.email || '',
          phone: first.tel?.[0] || parsed.phone || '',
          organization: parsed.organization || '',
        })
      );
    } catch {
      setStatus('Contact selection canceled or blocked. Enter details manually.');
    }
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={pickContact}
          className="px-2.5 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
        >
          <UserRound className="w-3.5 h-3.5" />
          Pick from Contacts
        </button>
        <span className="text-[11px] text-[#5b6270]">Stored as JSON object</span>
      </div>
      {status && <p className="text-[11px] text-[#945d06]">{status}</p>}
      <div className="grid sm:grid-cols-2 gap-2">
        <input
          type="text"
          disabled={disabled}
          value={parsed.name || ''}
          onChange={(e) => update('name', e.target.value)}
          placeholder="Full name"
          className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
        />
        <input
          type="text"
          disabled={disabled}
          value={parsed.organization || ''}
          onChange={(e) => update('organization', e.target.value)}
          placeholder="Organization"
          className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
        />
        <input
          type="email"
          disabled={disabled}
          value={parsed.email || ''}
          onChange={(e) => update('email', e.target.value)}
          placeholder="Email"
          className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
        />
        <input
          type="tel"
          disabled={disabled}
          value={parsed.phone || ''}
          onChange={(e) => update('phone', e.target.value)}
          placeholder="Phone"
          className="px-2 py-1 text-xs border border-[#cbc6bc] rounded bg-white"
        />
      </div>
    </div>
  );
}

export function LocationField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (nextJson: string) => void;
  disabled?: boolean;
}) {
  const [status, setStatus] = useState<string | null>(null);
  let parsed: { latitude?: number | string; longitude?: number | string; accuracy?: number | string } = {};
  try {
    if (value.trim().startsWith('{')) parsed = JSON.parse(value);
  } catch {
    parsed = {};
  }

  const update = (key: 'latitude' | 'longitude' | 'accuracy', raw: string) => {
    const next = { ...parsed, [key]: raw === '' ? '' : Number(raw) };
    if (next.latitude === '' && next.longitude === '' && !next.accuracy) {
      onChange('');
      return;
    }
    onChange(JSON.stringify(next));
  };

  const captureLocation = () => {
    setStatus(null);
    if (!navigator.geolocation) {
      setStatus('Browser geolocation unavailable. Enter latitude and longitude manually.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onChange(
          JSON.stringify({
            latitude: Math.round(pos.coords.latitude * 1e6) / 1e6,
            longitude: Math.round(pos.coords.longitude * 1e6) / 1e6,
            accuracy: Math.round(pos.coords.accuracy),
          })
        );
      },
      () => {
        setStatus('Location permission denied or unavailable. Enter coordinates manually.');
      },
      { timeout: 8000 }
    );
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={captureLocation}
          className="px-2.5 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
        >
          <MapPin className="w-3.5 h-3.5" />
          Use Current Location
        </button>
        <span className="text-[11px] text-[#5b6270]">Offline JSON (no external map call)</span>
      </div>
      {status && <p className="text-[11px] text-[#945d06]">{status}</p>}
      <div className="grid grid-cols-3 gap-2">
        <label className="text-[11px] text-[#5b6270]">
          Latitude
          <input
            type="number"
            step="any"
            disabled={disabled}
            value={parsed.latitude ?? ''}
            onChange={(e) => update('latitude', e.target.value)}
            placeholder="51.5074"
            className="mt-0.5 w-full px-2 py-1 text-xs font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[11px] text-[#5b6270]">
          Longitude
          <input
            type="number"
            step="any"
            disabled={disabled}
            value={parsed.longitude ?? ''}
            onChange={(e) => update('longitude', e.target.value)}
            placeholder="-0.1278"
            className="mt-0.5 w-full px-2 py-1 text-xs font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[11px] text-[#5b6270]">
          Accuracy (m)
          <input
            type="number"
            step="1"
            disabled={disabled}
            value={parsed.accuracy ?? ''}
            onChange={(e) => update('accuracy', e.target.value)}
            placeholder="10"
            className="mt-0.5 w-full px-2 py-1 text-xs font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
      </div>
    </div>
  );
}

export function JsonField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  let valid: boolean | null = null;
  if (value.trim()) {
    try {
      JSON.parse(value);
      valid = true;
    } catch {
      valid = false;
    }
  }

  const formatJson = () => {
    try {
      onChange(JSON.stringify(JSON.parse(value), null, 2));
    } catch {
      // Keep raw input for user to fix
    }
  };

  return (
    <div className="space-y-1">
      <textarea
        rows={4}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder='{"key": "value"}'
        className="w-full px-2.5 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
      />
      <div className="flex items-center justify-between text-[11px]">
        {valid === true ? (
          <span className="inline-flex items-center gap-1 text-[#1d6b66]">
            <Check className="w-3 h-3" /> Valid JSON
          </span>
        ) : valid === false ? (
          <span className="inline-flex items-center gap-1 text-[#9e2f2f]">
            <AlertCircle className="w-3 h-3" /> Invalid JSON syntax
          </span>
        ) : (
          <span className="text-[#5b6270]">Enter valid JSON text</span>
        )}
        {valid === true && !disabled && (
          <button
            type="button"
            onClick={formatJson}
            className="text-[#2c4c86] hover:underline cursor-pointer"
          >
            Format JSON
          </button>
        )}
      </div>
    </div>
  );
}

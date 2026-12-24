/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Mic,
  Video,
  Upload,
  Square,
  Trash2,
  Download,
  RefreshCw,
} from 'lucide-react';

export interface MediaAsset {
  __media__: true;
  kind: 'file' | 'camera' | 'audio' | 'video';
  name: string;
  mime: string;
  size: number;
  dataUrl?: string;
  truncated?: boolean;
}

export function isMediaAsset(val: unknown): val is MediaAsset {
  return typeof val === 'object' && val !== null && '__media__' in val;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Cap persisted data URLs so localStorage remains reliable across reloads.
const MAX_INLINE_DATA_URL_BYTES = 1.5 * 1024 * 1024;

// Never render SVG or HTML inline for XSS safety.
const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const SAFE_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/ogg',
  'audio/webm',
  'audio/mp4',
  'audio/flac',
]);
const SAFE_VIDEO_MIMES = new Set(['video/webm', 'video/mp4', 'video/ogg', 'video/quicktime']);

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read captured media.'));
    reader.readAsDataURL(blob);
  });
}

function normalizeMime(rawMime: string): string {
  return (rawMime || 'application/octet-stream').split(';')[0].trim().toLowerCase();
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function MediaPreviewInline({ asset }: { asset: MediaAsset }) {
  const mime = normalizeMime(asset.mime);
  if (asset.dataUrl && SAFE_IMAGE_MIMES.has(mime)) {
    return (
      <img
        src={asset.dataUrl}
        alt={asset.name}
        className="max-w-[200px] max-h-[140px] rounded border border-[#e1ded7] object-cover"
      />
    );
  }
  if (asset.dataUrl && SAFE_AUDIO_MIMES.has(mime)) {
    return <audio controls preload="metadata" src={asset.dataUrl} className="w-full max-w-[260px]" />;
  }
  if (asset.dataUrl && SAFE_VIDEO_MIMES.has(mime)) {
    return (
      <video
        controls
        preload="metadata"
        src={asset.dataUrl}
        className="max-w-[260px] max-h-[180px] rounded border border-[#e1ded7]"
      />
    );
  }
  return null;
}

interface MediaFieldProps {
  value: MediaAsset | null;
  onChange: (next: MediaAsset | null) => void;
  disabled?: boolean;
  allowedMimeTypes?: string[];
  allowedExtensions?: string[];
  multiple?: boolean;
}

function buildAcceptString(
  fallback: string,
  allowedMimeTypes?: string[],
  allowedExtensions?: string[]
): string {
  const parts: string[] = [];
  (allowedMimeTypes || []).forEach((m) => {
    const clean = m.trim().toLowerCase();
    if (clean) parts.push(clean);
  });
  (allowedExtensions || []).forEach((e) => {
    const clean = e.trim().toLowerCase();
    if (clean) parts.push(clean.startsWith('.') ? clean : `.${clean}`);
  });
  return parts.length > 0 ? Array.from(new Set(parts)).join(',') : fallback;
}

export function FilePickerField({
  value,
  onChange,
  disabled,
  allowedMimeTypes,
  allowedExtensions,
  multiple,
}: MediaFieldProps) {
  const [error, setError] = useState<string | null>(null);
  const acceptAttr = buildAcceptString('', allowedMimeTypes, allowedExtensions);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const mime = normalizeMime(file.type);
    const safeForInline =
      SAFE_IMAGE_MIMES.has(mime) || SAFE_AUDIO_MIMES.has(mime) || SAFE_VIDEO_MIMES.has(mime);
    let dataUrl: string | undefined;
    let truncated = false;
    if (safeForInline && file.size <= MAX_INLINE_DATA_URL_BYTES) {
      try {
        dataUrl = await blobToDataUrl(file);
      } catch {
        setError('Could not read file for preview.');
      }
    } else if (safeForInline && file.size > MAX_INLINE_DATA_URL_BYTES) {
      truncated = true;
    }
    onChange({
      __media__: true,
      kind: 'file',
      name: file.name,
      mime,
      size: file.size,
      dataUrl,
      truncated,
    });
    e.target.value = '';
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          Choose File
          <input
            type="file"
            accept={acceptAttr || undefined}
            multiple={Boolean(multiple)}
            onChange={handleFile}
            disabled={disabled}
            className="sr-only"
          />
        </label>
        {acceptAttr && (
          <span className="text-[10.5px] font-mono text-[#5b6270]">Accept: {acceptAttr}</span>
        )}
      </div>
      {error && <p className="text-[11px] text-[#9e2f2f]">{error}</p>}
      {value && <SelectedAssetCard asset={value} onClear={() => onChange(null)} disabled={disabled} />}
    </div>
  );
}

export function CameraCaptureField({
  value,
  onChange,
  disabled,
  allowedMimeTypes,
  allowedExtensions,
}: MediaFieldProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cameraAccept = buildAcceptString(
    'image/png,image/jpeg,image/gif,image/webp',
    allowedMimeTypes,
    allowedExtensions
  );

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setLive(false);
  };

  useEffect(() => stopStream, []);

  const startCamera = async () => {
    setError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('Live camera API unavailable in this browser. Use Upload / Snap Photo instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      setLive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 20);
    } catch {
      setError('Camera permission denied or no camera detected. Use the photo picker fallback below.');
    }
  };

  const takeSnapshot = () => {
    const vid = videoRef.current;
    if (!vid) return;
    const width = vid.videoWidth || 640;
    const height = vid.videoHeight || 480;
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const approxBytes = Math.round((dataUrl.length * 3) / 4);
    onChange({
      __media__: true,
      kind: 'camera',
      name: `snapshot_${Date.now()}.jpg`,
      mime: 'image/jpeg',
      size: approxBytes,
      dataUrl,
    });
    stopStream();
  };

  const handleFallback = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const mime = normalizeMime(file.type);
    if (!SAFE_IMAGE_MIMES.has(mime)) {
      setError('Choose a PNG, JPEG, GIF, or WEBP image.');
      return;
    }
    const dataUrl = file.size <= MAX_INLINE_DATA_URL_BYTES ? await blobToDataUrl(file) : undefined;
    onChange({
      __media__: true,
      kind: 'camera',
      name: file.name,
      mime,
      size: file.size,
      dataUrl,
      truncated: file.size > MAX_INLINE_DATA_URL_BYTES,
    });
    e.target.value = '';
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <div className="flex flex-wrap items-center gap-2">
        {!live ? (
          <button
            type="button"
            disabled={disabled}
            onClick={startCamera}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            <Camera className="w-3.5 h-3.5" />
            Open Camera
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={takeSnapshot}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#1d6b66] hover:bg-[#165450] text-white text-xs font-medium cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              Take Photo
            </button>
            <button
              type="button"
              onClick={stopStream}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer"
            >
              Close Camera
            </button>
          </>
        )}
        <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          Upload / Snap
          <input
            type="file"
            accept={cameraAccept}
            capture="environment"
            onChange={handleFallback}
            disabled={disabled}
            className="sr-only"
          />
        </label>
      </div>

      {live && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full max-w-[360px] rounded border border-[#cbc6bc] bg-black"
        />
      )}
      {error && <p className="text-[11px] text-[#9e2f2f]">{error}</p>}
      {value && <SelectedAssetCard asset={value} onClear={() => onChange(null)} disabled={disabled} />}
    </div>
  );
}

export function AudioRecorderField({
  value,
  onChange,
  disabled,
  allowedMimeTypes,
  allowedExtensions,
}: MediaFieldProps) {
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const [recording, setRecording] = useState(false);
  const audioAccept = buildAcceptString('audio/*', allowedMimeTypes, allowedExtensions);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const cleanup = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
    setRecording(false);
  };

  useEffect(() => cleanup, []);

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined') {
      setError('Audio recording API unavailable. Use Upload Audio instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/ogg')
          ? 'audio/ogg'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        const finalMime = normalizeMime(recorder.mimeType || mimeType || 'audio/webm');
        const blob = new Blob(chunksRef.current, { type: finalMime });
        const dataUrl = blob.size <= MAX_INLINE_DATA_URL_BYTES ? await blobToDataUrl(blob) : undefined;
        const ext = finalMime.includes('ogg') ? 'ogg' : finalMime.includes('mp4') ? 'm4a' : 'webm';
        onChange({
          __media__: true,
          kind: 'audio',
          name: `audio_${Date.now()}.${ext}`,
          mime: finalMime,
          size: blob.size,
          dataUrl,
          truncated: blob.size > MAX_INLINE_DATA_URL_BYTES,
        });
        cleanup();
      };

      recorder.start();
      setElapsed(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    } catch {
      setError('Microphone permission denied or unavailable. Use the audio file picker fallback below.');
      cleanup();
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleFallback = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const mime = normalizeMime(file.type || 'audio/mpeg');
    const dataUrl = file.size <= MAX_INLINE_DATA_URL_BYTES ? await blobToDataUrl(file) : undefined;
    onChange({
      __media__: true,
      kind: 'audio',
      name: file.name,
      mime,
      size: file.size,
      dataUrl,
      truncated: file.size > MAX_INLINE_DATA_URL_BYTES,
    });
    e.target.value = '';
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <div className="flex flex-wrap items-center gap-2">
        {!recording ? (
          <button
            type="button"
            disabled={disabled}
            onClick={startRecording}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            <Mic className="w-3.5 h-3.5" />
            Record Audio
          </button>
        ) : (
          <button
            type="button"
            onClick={stopRecording}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#9e2f2f] hover:bg-[#822424] text-white text-xs font-medium cursor-pointer"
          >
            <Square className="w-3 h-3" />
            Stop ({formatTimer(elapsed)})
          </button>
        )}
        <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          Upload Audio
          <input
            type="file"
            accept={audioAccept}
            capture="user"
            onChange={handleFallback}
            disabled={disabled}
            className="sr-only"
          />
        </label>
      </div>
      {error && <p className="text-[11px] text-[#9e2f2f]">{error}</p>}
      {value && <SelectedAssetCard asset={value} onClear={() => onChange(null)} disabled={disabled} />}
    </div>
  );
}

export function VideoRecorderField({
  value,
  onChange,
  disabled,
  allowedMimeTypes,
  allowedExtensions,
}: MediaFieldProps) {
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const videoAccept = buildAcceptString('video/*', allowedMimeTypes, allowedExtensions);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const cleanup = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (previewRef.current) {
      previewRef.current.srcObject = null;
    }
    recorderRef.current = null;
    setRecording(false);
  };

  useEffect(() => cleanup, []);

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined') {
      setError('Video recording API unavailable. Use Upload Video instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : MediaRecorder.isTypeSupported('video/mp4')
          ? 'video/mp4'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      setRecording(true);
      setElapsed(0);
      window.setTimeout(() => {
        if (previewRef.current) {
          previewRef.current.srcObject = stream;
          previewRef.current.play().catch(() => {});
        }
      }, 20);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        const finalMime = normalizeMime(recorder.mimeType || mimeType || 'video/webm');
        const blob = new Blob(chunksRef.current, { type: finalMime });
        const dataUrl = blob.size <= MAX_INLINE_DATA_URL_BYTES ? await blobToDataUrl(blob) : undefined;
        const ext = finalMime.includes('mp4') ? 'mp4' : 'webm';
        onChange({
          __media__: true,
          kind: 'video',
          name: `video_${Date.now()}.${ext}`,
          mime: finalMime,
          size: blob.size,
          dataUrl,
          truncated: blob.size > MAX_INLINE_DATA_URL_BYTES,
        });
        cleanup();
      };

      recorder.start();
      timerRef.current = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    } catch {
      setError('Camera/microphone permission denied or unavailable. Use the video file picker fallback below.');
      cleanup();
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleFallback = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const mime = normalizeMime(file.type || 'video/mp4');
    const dataUrl = file.size <= MAX_INLINE_DATA_URL_BYTES ? await blobToDataUrl(file) : undefined;
    onChange({
      __media__: true,
      kind: 'video',
      name: file.name,
      mime,
      size: file.size,
      dataUrl,
      truncated: file.size > MAX_INLINE_DATA_URL_BYTES,
    });
    e.target.value = '';
  };

  return (
    <div className="space-y-2 border border-[#e1ded7] rounded p-2.5 bg-[#fcfbf9]">
      <div className="flex flex-wrap items-center gap-2">
        {!recording ? (
          <button
            type="button"
            disabled={disabled}
            onClick={startRecording}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            <Video className="w-3.5 h-3.5" />
            Record Video
          </button>
        ) : (
          <button
            type="button"
            onClick={stopRecording}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#9e2f2f] hover:bg-[#822424] text-white text-xs font-medium cursor-pointer"
          >
            <Square className="w-3 h-3" />
            Stop ({formatTimer(elapsed)})
          </button>
        )}
        <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          Upload Video
          <input
            type="file"
            accept={videoAccept}
            capture="environment"
            onChange={handleFallback}
            disabled={disabled}
            className="sr-only"
          />
        </label>
      </div>
      {recording && (
        <video
          ref={previewRef}
          autoPlay
          playsInline
          muted
          className="w-full max-w-[360px] rounded border border-[#cbc6bc] bg-black"
        />
      )}
      {error && <p className="text-[11px] text-[#9e2f2f]">{error}</p>}
      {value && <SelectedAssetCard asset={value} onClear={() => onChange(null)} disabled={disabled} />}
    </div>
  );
}

function SelectedAssetCard({
  asset,
  onClear,
  disabled,
}: {
  asset: MediaAsset;
  onClear: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="pt-1.5 space-y-1.5">
      <MediaPreviewInline asset={asset} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5b6270]">
        <span className="font-mono truncate">
          {asset.name} · {asset.mime} · {formatBytes(asset.size)}
        </span>
        <div className="flex items-center gap-2">
          {asset.dataUrl && (
            <a
              href={asset.dataUrl}
              download={asset.name}
              className="inline-flex items-center gap-1 text-[#2c4c86] hover:underline"
            >
              <Download className="w-3 h-3" />
              Save
            </a>
          )}
          {!disabled && (
            <button
              type="button"
              onClick={onClear}
              className="inline-flex items-center gap-1 text-[#9e2f2f] hover:underline cursor-pointer"
            >
              {asset.kind === 'camera' ? <RefreshCw className="w-3 h-3" /> : <Trash2 className="w-3 h-3" />}
              Clear
            </button>
          )}
        </div>
      </div>
      {asset.truncated && (
        <p className="text-[11px] text-[#945d06]">
          Saved metadata only (exceeds 1.5 MB browser preview limit). Use the local Python server for large file storage.
        </p>
      )}
    </div>
  );
}

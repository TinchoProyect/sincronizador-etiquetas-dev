import React, { useEffect, useRef, useState } from 'react';
import { Camera, Video, Paperclip, Loader2, X, Square, CircleDot } from 'lucide-react';

/**
 * Redimensiona en el navegador fotos grandes (> 1.5 MB) para que en 4G rural
 * suban rápido y sin agotar el ancho de banda de la planta.
 */
async function optimizarFotoEnCliente(file) {
  if (!file || !String(file.type || '').startsWith('image/')) return file;
  if (file.type === 'image/webp' || file.size <= 1.5 * 1024 * 1024) return file;
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const MAX_DIM = 1800;
        let { width, height } = img;
        if (width <= MAX_DIM && height <= MAX_DIM && file.size <= 3 * 1024 * 1024) {
          URL.revokeObjectURL(url);
          resolve(file);
          return;
        }
        if (width > height && width > MAX_DIM) {
          height = Math.round((height * MAX_DIM) / width);
          width = MAX_DIM;
        } else if (height >= width && height > MAX_DIM) {
          width = Math.round((width * MAX_DIM) / height);
          height = MAX_DIM;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(url);
            if (!blob || blob.size >= file.size) {
              resolve(file);
              return;
            }
            const cleanName = String(file.name || 'foto_planta.jpg').replace(/\.[^.]+$/, '') + '.jpg';
            resolve(new File([blob], cleanName, { type: 'image/jpeg' }));
          },
          'image/jpeg',
          0.86
        );
      } catch (_) {
        URL.revokeObjectURL(url);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

function detectarCategoriaAuto(file, scope = 'LOTE') {
  const mime = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  if (mime === 'application/pdf' || name.endsWith('.pdf')) {
    return scope === 'VIDRIERA' ? 'CERTIFICADO_PRODUCTOR' : 'CERTIFICADO_LOTE';
  }
  if (mime.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(name)) {
    return scope === 'VIDRIERA' ? 'VIDEO_PLANTA_PRODUCTOR' : 'VIDEO_PRODUCTO';
  }
  if (mime.startsWith('audio/') || /\.(mp3|m4a|ogg|wav)$/i.test(name)) {
    return 'AUDIO_PRODUCTOR';
  }
  return scope === 'VIDRIERA' ? 'FOTO_PLANTA_PRODUCTOR' : 'FOTO_LOTE';
}

function esDispositivoMovil() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

/**
 * Barra limpia de 3 botones de 1 toque para captura directa con cámara móvil
 * (foto o video corto) o adjunto de galería/PDF, con fallback webcam en escritorio.
 */
export default function PoolMediaCaptureBar({
  scope = 'LOTE',
  onCaptureFile,
  disabled = false,
  uploading = false,
  allowPdf = true,
  hint = 'En el celular se abre directo la cámara trasera. Para video, ideal 15 a 30 seg mostrando el lote.'
}) {
  const photoInputRef = useRef(null);
  const videoInputRef = useRef(null);
  const fileInputRef = useRef(null);

  const [procesando, setProcesando] = useState(false);
  const [webcamMode, setWebcamMode] = useState(null); // 'photo' | 'video' | null
  const [webcamError, setWebcamError] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);

  const videoElRef = useRef(null);
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);

  const detenerWebcam = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try { recorderRef.current.stop(); } catch (_) {}
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsRecording(false);
    setRecSec(0);
    setWebcamMode(null);
    setWebcamError('');
  };

  useEffect(() => () => detenerWebcam(), []);

  const entregarArchivo = async (rawFile, forcedCat = null) => {
    if (!rawFile || !onCaptureFile) return;
    try {
      setProcesando(true);
      const optimizado = await optimizarFotoEnCliente(rawFile);
      const categoria = forcedCat || detectarCategoriaAuto(optimizado, scope);
      await onCaptureFile(optimizado, categoria);
    } finally {
      setProcesando(false);
    }
  };

  const abrirWebcamEscritorio = async (mode) => {
    setWebcamError('');
    if (!navigator?.mediaDevices?.getUserMedia) {
      if (mode === 'photo') photoInputRef.current?.click();
      else videoInputRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: mode === 'video'
      });
      streamRef.current = stream;
      setWebcamMode(mode);
      requestAnimationFrame(() => {
        if (videoElRef.current) {
          videoElRef.current.srcObject = stream;
          videoElRef.current.play().catch(() => {});
        }
      });
    } catch (_) {
      setWebcamError('No se pudo abrir la cámara. Podés elegir un archivo guardado.');
      if (mode === 'photo') photoInputRef.current?.click();
      else videoInputRef.current?.click();
    }
  };

  const tomarFotoWebcam = () => {
    const vid = videoElRef.current;
    if (!vid) return;
    const canvas = document.createElement('canvas');
    canvas.width = vid.videoWidth || 1280;
    canvas.height = vid.videoHeight || 720;
    canvas.getContext('2d').drawImage(vid, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(async (blob) => {
      if (!blob) return;
      const f = new File([blob], `captura_${Date.now()}.jpg`, { type: 'image/jpeg' });
      detenerWebcam();
      await entregarArchivo(f, scope === 'VIDRIERA' ? 'FOTO_PLANTA_PRODUCTOR' : 'FOTO_LOTE');
    }, 'image/jpeg', 0.88);
  };

  const toggleGrabarVideoWebcam = () => {
    if (isRecording && recorderRef.current) {
      recorderRef.current.stop();
      return;
    }
    if (!streamRef.current) return;
    chunksRef.current = [];
    const mimePref = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : 'video/webm';
    const rec = new MediaRecorder(streamRef.current, { mimeType: mimePref });
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    rec.onstop = async () => {
      const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'video/webm' });
      const f = new File([blob], `video_${Date.now()}.webm`, { type: 'video/webm' });
      detenerWebcam();
      await entregarArchivo(f, scope === 'VIDRIERA' ? 'VIDEO_PLANTA_PRODUCTOR' : 'VIDEO_PRODUCTO');
    };
    rec.start();
    recorderRef.current = rec;
    setIsRecording(true);
    setRecSec(0);
    timerRef.current = setInterval(() => {
      setRecSec((s) => {
        if (s >= 29) {
          try { rec.stop(); } catch (_) {}
          return 30;
        }
        return s + 1;
      });
    }, 1000);
  };

  const ocupado = disabled || uploading || procesando;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.42rem' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.4rem' }}>
        <button
          type="button"
          disabled={ocupado}
          onClick={() => {
            if (esDispositivoMovil()) photoInputRef.current?.click();
            else abrirWebcamEscritorio('photo');
          }}
          className="pmprod-btn pmprod-btn-primary"
          style={{ justifyContent: 'center', fontSize: '0.78rem', padding: '0.52rem 0.65rem' }}
        >
          <Camera size={15} /> Sacar foto
        </button>

        <button
          type="button"
          disabled={ocupado}
          onClick={() => {
            if (esDispositivoMovil()) videoInputRef.current?.click();
            else abrirWebcamEscritorio('video');
          }}
          className="pmprod-btn pmprod-btn-dark"
          style={{ justifyContent: 'center', fontSize: '0.78rem', padding: '0.52rem 0.65rem' }}
        >
          <Video size={15} /> Grabar video
        </button>

        <button
          type="button"
          disabled={ocupado}
          onClick={() => fileInputRef.current?.click()}
          className="pmprod-btn"
          style={{ justifyContent: 'center', fontSize: '0.78rem', padding: '0.52rem 0.65rem' }}
        >
          <Paperclip size={15} /> {allowPdf ? 'Archivo / PDF' : 'Elegir archivo'}
        </button>
      </div>

      {/* Inputs nativos ocultos: capture="environment" abre directo la cámara trasera en Android/iOS */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) entregarArchivo(f, scope === 'VIDRIERA' ? 'FOTO_PLANTA_PRODUCTOR' : 'FOTO_LOTE');
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) entregarArchivo(f, scope === 'VIDRIERA' ? 'VIDEO_PLANTA_PRODUCTOR' : 'VIDEO_PRODUCTO');
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept={allowPdf ? 'image/*,video/*,application/pdf' : 'image/*,video/*'}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) entregarArchivo(f);
        }}
      />

      {(uploading || procesando) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', color: '#047857', fontWeight: 700 }}>
          <Loader2 size={14} className="spinner" /> {procesando ? 'Preparando archivo...' : 'Subiendo...'}
        </div>
      )}
      {webcamError && (
        <div style={{ fontSize: '0.73rem', color: '#b45309' }}>{webcamError}</div>
      )}
      {hint && (
        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{hint}</div>
      )}

      {/* Modal opcional de webcam para PC / Notebook */}
      {webcamMode && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(15,23,42,0.82)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem'
          }}
        >
          <div style={{ background: '#fff', borderRadius: '14px', maxWidth: '520px', width: '100%', padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '0.92rem' }}>
                {webcamMode === 'photo' ? '📷 Capturar foto con cámara' : '🎥 Grabar video corto (máx. 30 seg)'}
              </strong>
              <button type="button" onClick={detenerWebcam} className="pmprod-btn" style={{ padding: '0.25rem 0.45rem' }}>
                <X size={15} />
              </button>
            </div>
            <video ref={videoElRef} muted playsInline style={{ width: '100%', borderRadius: '10px', background: '#0f172a', maxHeight: '340px', objectFit: 'cover' }} />
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  const m = webcamMode;
                  detenerWebcam();
                  if (m === 'photo') photoInputRef.current?.click();
                  else videoInputRef.current?.click();
                }}
                className="pmprod-btn"
                style={{ fontSize: '0.76rem' }}
              >
                Elegir archivo de la PC
              </button>
              {webcamMode === 'photo' ? (
                <button type="button" onClick={tomarFotoWebcam} className="pmprod-btn pmprod-btn-primary">
                  <Camera size={15} /> Tomar foto ahora
                </button>
              ) : (
                <button
                  type="button"
                  onClick={toggleGrabarVideoWebcam}
                  className={`pmprod-btn ${isRecording ? 'pmprod-btn-danger' : 'pmprod-btn-primary'}`}
                >
                  {isRecording ? <><Square size={14} /> Detener ({recSec}s / 30s)</> : <><CircleDot size={15} /> Iniciar grabación</>}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

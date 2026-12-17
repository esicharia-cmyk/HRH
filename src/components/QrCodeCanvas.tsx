import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrCodeCanvas({ value, size = 128 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, { width: size, margin: 1, color: { dark: '#0F2342', light: '#FFFFFF' } })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ width: size, height: size }}
        className="flex items-center justify-center bg-slate-100 border border-slate-200 text-xs text-slate-500"
      >
        QR
      </div>
    );
  }

  return (
    <img
      src={dataUrl}
      alt="Asset QR Code"
      width={size}
      height={size}
      className="border border-slate-200 bg-white rounded"
    />
  );
}

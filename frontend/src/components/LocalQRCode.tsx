import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { QrCode } from 'lucide-react';

interface LocalQRCodeProps {
  value: string;
  size?: number;
  alt?: string;
  className?: string;
}

export async function generateQrDataUrl(value: string, size = 400): Promise<string> {
  return QRCode.toDataURL(value, {
    width: size,
    margin: 2,
    errorCorrectionLevel: 'M'
  });
}

export async function downloadLocalQrPng(value: string, filename: string, size = 500): Promise<void> {
  const dataUrl = await generateQrDataUrl(value, size);
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export const LocalQRCode: React.FC<LocalQRCodeProps> = ({
  value,
  size = 240,
  alt = 'QR Code',
  className = 'w-44 h-44 object-contain'
}) => {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    if (!value) {
      setDataUrl('');
      return;
    }
    generateQrDataUrl(value, size)
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch((err) => {
        console.warn('Gagal merender QR lokal:', err);
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <div className={`${className} bg-slate-50 border border-slate-100 rounded-lg flex items-center justify-center text-slate-300`}>
        <QrCode size={36} />
      </div>
    );
  }

  return <img src={dataUrl} alt={alt} className={className} />;
};

export default LocalQRCode;

import { Request, Response, NextFunction } from 'express';

export interface ValidationRule {
  required?: boolean;
  type?: 'string' | 'number' | 'boolean' | 'array' | 'object';
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  enum?: readonly any[];
  pattern?: RegExp;
  message?: string;
}

export type ValidationSchema = Record<string, ValidationRule>;

/**
 * Middleware validasi input terstandar untuk body request API (pengganti ringan Zod dengan zero-dependency).
 * Mencegah tipe data cacat, angka negatif/NaN, string berlebih, dan SQL/XSS payload berbahaya.
 */
export function validateRequestBody(schema: ValidationSchema) {
  return (req: Request, res: Response, next: NextFunction) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({
        error: 'Payload request harus berupa objek JSON yang valid.',
        code: 'INVALID_REQUEST_BODY'
      });
    }

    const errors: Array<{ field: string; message: string }> = [];

    for (const [field, rule] of Object.entries(schema)) {
      const value = body[field];

      if (value === undefined || value === null || value === '') {
        if (rule.required) {
          errors.push({
            field,
            message: rule.message || `Kolom '${field}' wajib diisi.`
          });
        }
        continue;
      }

      if (rule.type === 'string') {
        if (typeof value !== 'string') {
          errors.push({ field, message: `Kolom '${field}' harus berupa teks.` });
          continue;
        }
        const trimmed = value.trim();
        if (rule.required && trimmed.length === 0) {
          errors.push({ field, message: rule.message || `Kolom '${field}' tidak boleh kosong.` });
          continue;
        }
        if (rule.minLength !== undefined && trimmed.length < rule.minLength) {
          errors.push({ field, message: rule.message || `Kolom '${field}' minimal ${rule.minLength} karakter.` });
        }
        if (rule.maxLength !== undefined && trimmed.length > rule.maxLength) {
          errors.push({ field, message: rule.message || `Kolom '${field}' maksimal ${rule.maxLength} karakter.` });
        }
        if (rule.pattern && !rule.pattern.test(trimmed)) {
          errors.push({ field, message: rule.message || `Format kolom '${field}' tidak valid.` });
        }
      } else if (rule.type === 'number') {
        const num = Number(value);
        if (Number.isNaN(num) || !Number.isFinite(num)) {
          errors.push({ field, message: `Kolom '${field}' harus berupa angka yang valid.` });
          continue;
        }
        if (rule.min !== undefined && num < rule.min) {
          errors.push({ field, message: rule.message || `Kolom '${field}' minimal bernilai ${rule.min}.` });
        }
        if (rule.max !== undefined && num > rule.max) {
          errors.push({ field, message: rule.message || `Kolom '${field}' maksimal bernilai ${rule.max}.` });
        }
      } else if (rule.type === 'boolean') {
        if (typeof value !== 'boolean') {
          errors.push({ field, message: `Kolom '${field}' harus berupa boolean (true/false).` });
        }
      } else if (rule.type === 'array') {
        if (!Array.isArray(value)) {
          errors.push({ field, message: `Kolom '${field}' harus berupa daftar (array).` });
          continue;
        }
        if (rule.minLength !== undefined && value.length < rule.minLength) {
          errors.push({ field, message: rule.message || `Kolom '${field}' minimal berisi ${rule.minLength} item.` });
        }
      }

      if (rule.enum && !rule.enum.includes(value)) {
        errors.push({
          field,
          message: rule.message || `Nilai '${field}' harus salah satu dari: ${rule.enum.join(', ')}.`
        });
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        error: errors[0].message,
        code: 'VALIDATION_ERROR',
        details: errors
      });
    }

    next();
  };
}

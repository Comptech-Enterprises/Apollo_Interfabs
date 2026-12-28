import React, { useRef, useState } from "react";
import { toast } from "sonner";
import type { BulkRowError } from "@/lib/api";

export interface BulkReport {
  message: string;
  errors: BulkRowError[];
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function csvCell(v: string | number) {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function BulkUploadButtons({
  onUploaded,
  onReport,
  templateDownload,
  templateFilename,
  uploadFn,
  downloadLabel = "Download template",
  uploadLabel = "Bulk upload",
}: {
  onUploaded: () => void;
  onReport: (report: BulkReport | null) => void;
  templateDownload: () => Promise<Blob>;
  templateFilename: string;
  uploadFn: (file: File) => Promise<{ status: number; data: { ok: boolean; message?: string; errors?: BulkRowError[]; [k: string]: any } }>;
  downloadLabel?: string;
  uploadLabel?: string;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [uploading, setUploading] = useState(false);

  const handleTemplate = async () => {
    setDownloading(true);
    try {
      downloadBlob(await templateDownload(), templateFilename);
    } catch (err: any) {
      toast.error(err.message || "Could not download the template");
    } finally {
      setDownloading(false);
    }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    onReport(null);
    try {
      const { status, data } = await uploadFn(file);
      if (status >= 200 && status < 300 && data.ok) {
        toast.success(data.message || "Upload complete");
        onUploaded();
      } else {
        const message = data.message || "Upload failed";
        toast.error(message);
        onReport({ message, errors: data.errors ?? [] });
      }
    } catch {
      toast.error("Upload failed. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <button type="button" onClick={handleTemplate} disabled={downloading} className="btn-secondary cursor-pointer">
        {downloading ? "Preparing..." : downloadLabel}
      </button>
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={uploading}
        className="btn-secondary cursor-pointer"
      >
        {uploading ? "Uploading..." : uploadLabel}
      </button>
      <input ref={fileRef} type="file" accept=".xlsx" onChange={handleFile} className="hidden" />
    </>
  );
}

export function BulkErrorPanel({ report, onClose }: { report: BulkReport; onClose: () => void }) {
  const { message, errors } = report;
  const downloadErrors = () => {
    const lines = ["Row,Column,Problem", ...errors.map((e) => [e.row, e.column, e.message].map(csvCell).join(","))];
    downloadBlob(new Blob([lines.join("\n")], { type: "text/csv" }), "upload-errors.csv");
  };

  return (
    <div className="card mb-4 border-red-200">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-red-700">{message}</p>
        <div className="flex gap-2">
          {errors.length > 0 && (
            <button type="button" onClick={downloadErrors} className="btn-secondary cursor-pointer text-sm">
              Download error report
            </button>
          )}
          <button type="button" onClick={onClose} className="btn-secondary cursor-pointer text-sm">
            Close
          </button>
        </div>
      </div>
      {errors.length > 0 && (
        <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-50">
              <tr>
                <th className="th">Row</th>
                <th className="th">Column</th>
                <th className="th">Problem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {errors.map((e, i) => (
                <tr key={i}>
                  <td className="td font-mono">{e.row}</td>
                  <td className="td whitespace-nowrap font-medium">{e.column}</td>
                  <td className="td text-red-700">{e.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

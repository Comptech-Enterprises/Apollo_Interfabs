import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiIPWhitelist } from "@/lib/api";
import { PageHeader } from "@/components/ui";

type WhitelistedIP = {
  id: string;
  ip: string;
  label: string;
  active: boolean;
  createdAt: string;
};

export function IPWhitelistPage() {
  const [ips, setIps] = useState<WhitelistedIP[]>([]);
  const [loading, setLoading] = useState(true);
  const [newIp, setNewIp] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [adding, setAdding] = useState(false);

  const load = async () => {
    try {
      const data = await apiIPWhitelist.list();
      setIps(data);
    } catch {
      toast.error("Failed to load IP whitelist.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedIp = newIp.trim();
    const trimmedLabel = newLabel.trim();
    if (!trimmedIp || !trimmedLabel) return;

    setAdding(true);
    try {
      const res = await apiIPWhitelist.add(trimmedIp, trimmedLabel);
      toast.success(res.message);
      setNewIp("");
      setNewLabel("");
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to add IP.");
    } finally {
      setAdding(false);
    }
  };

  const handleToggle = async (entry: WhitelistedIP) => {
    try {
      const res = await apiIPWhitelist.toggleActive(entry.id, !entry.active);
      toast.success(res.message);
      setIps((prev) => prev.map((e) => (e.id === entry.id ? { ...e, active: !e.active } : e)));
    } catch (err: any) {
      toast.error(err.message || "Failed to update.");
    }
  };

  const handleRemove = async (entry: WhitelistedIP) => {
    if (!confirm(`Remove ${entry.ip} (${entry.label})?`)) return;
    try {
      const res = await apiIPWhitelist.remove(entry.id);
      toast.success(res.message);
      setIps((prev) => prev.filter((e) => e.id !== entry.id));
    } catch (err: any) {
      toast.error(err.message || "Failed to remove.");
    }
  };

  return (
    <>
      <PageHeader title="IP Whitelist" />

      <div className="card mb-4">
        <p className="text-sm text-slate-600 mb-4">
          Only whitelisted IP addresses can access the portal. If no IPs are added, all IPs are allowed.
          Localhost is always allowed.
        </p>
        <form onSubmit={handleAdd} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            placeholder="IP address (e.g. 182.69.182.212)"
            value={newIp}
            onChange={(e) => setNewIp(e.target.value)}
            className="input flex-1"
            required
          />
          <input
            type="text"
            placeholder="Label (e.g. Main Office)"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            className="input flex-1"
            required
          />
          <button
            type="submit"
            disabled={adding}
            className="btn-primary px-6 py-2 text-sm whitespace-nowrap cursor-pointer"
          >
            {adding ? "Adding..." : "Add IP"}
          </button>
        </form>
      </div>

      {loading ? (
        <div className="text-center py-12 text-slate-400">Loading...</div>
      ) : ips.length === 0 ? (
        <div className="card text-center py-12 text-slate-400">
          No IPs whitelisted. All IPs are currently allowed.
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                <th className="pb-3 pr-4">IP Address</th>
                <th className="pb-3 pr-4">Label</th>
                <th className="pb-3 pr-4">Status</th>
                <th className="pb-3 pr-4">Added</th>
                <th className="pb-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ips.map((entry) => (
                <tr key={entry.id} className={!entry.active ? "opacity-50" : ""}>
                  <td className="py-3 pr-4 font-mono text-slate-900">{entry.ip}</td>
                  <td className="py-3 pr-4 text-slate-700">{entry.label}</td>
                  <td className="py-3 pr-4">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        entry.active
                          ? "bg-green-100 text-green-700"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {entry.active ? "Active" : "Inactive"}
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-slate-500">
                    {new Date(entry.createdAt).toLocaleDateString()}
                  </td>
                  <td className="py-3 text-right space-x-2">
                    <button
                      onClick={() => handleToggle(entry)}
                      className="text-xs font-medium text-blue-600 hover:text-blue-800 cursor-pointer"
                    >
                      {entry.active ? "Disable" : "Enable"}
                    </button>
                    <button
                      onClick={() => handleRemove(entry)}
                      className="text-xs font-medium text-red-600 hover:text-red-800 cursor-pointer"
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

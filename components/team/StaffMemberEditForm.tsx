"use client";

import { useRef, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";

interface StaffFormData {
  first_name: string;
  last_name: string;
  name: string;
  role: string;
  can_manage: boolean;
  can_clean: boolean;
  can_mechanical: boolean;
  can_override_prices: boolean;
  is_trainee?: boolean;
  can_handover?: boolean;
  can_setup?: boolean;
  photo_url: string;
  phone: string;
  email: string;
  notes: string;
  active: boolean;
}

interface StaffMemberEditFormProps {
  formData: StaffFormData;
  setFormData: React.Dispatch<React.SetStateAction<StaffFormData>>;
  isSaving: boolean;
  saveError: string;
  isUploading: boolean;
  uploadError: string;
  onSave: () => void;
  onCancel: () => void;
  onRoleChange: (newRole: string) => void;
  onFileUpload: (e: ChangeEvent<HTMLInputElement>) => void;
  canEditPricePermission?: boolean;
  /** 251: the viewer has set-up rights, so may give or take the set-up tick. */
  canEditSetup?: boolean;
}

export default function StaffMemberEditForm({
  formData,
  setFormData,
  isSaving,
  saveError,
  isUploading,
  uploadError,
  onSave,
  onCancel,
  onRoleChange,
  onFileUpload,
  canEditPricePermission = false,
  canEditSetup = false,
}: StaffMemberEditFormProps) {
  const t = useTranslations("staffTeamMember");
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      {saveError && (
        <div
          style={{
            padding: "var(--space-4)",
            background: "rgb(var(--error) / 0.1)",
            border: "1px solid rgb(var(--error) / 0.3)",
            borderRadius: "var(--radius)",
            color: "rgb(var(--error))",
            fontSize: "14px",
          }}
        >
          {saveError}
        </div>
      )}

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.firstName")}
        </label>
        <input
          type="text"
          value={formData.first_name}
          onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
          required
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
          }}
        />
      </div>

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.lastName")}
        </label>
        <input
          type="text"
          value={formData.last_name}
          onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
          required
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
          }}
        />
      </div>

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.role")}
        </label>
        <select
          data-testid="staff-role"
          value={formData.role === "admin" ? "admin" : formData.can_manage ? "manager" : "staff"}
          onChange={(e) => onRoleChange(e.target.value)}
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
          }}
        >
          <option value="staff">{t("roles.staff")}</option>
          <option value="manager">{t("roles.manager")}</option>
          {/* 253: only someone with set-up rights can make an admin (the database refuses it too). */}
          <option value="admin" disabled={!canEditSetup && formData.role !== "admin"}>{t("roles.admin")}</option>
        </select>
      </div>

      <div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "14px", cursor: "not-allowed", opacity: 0.6 }}>
          <input
            type="checkbox"
            checked={formData.can_manage}
            disabled={true}
            style={{ cursor: "not-allowed" }}
          />
          {t("fields.canManage")}
        </label>
      </div>

      <div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "14px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={formData.can_clean}
            onChange={(e) => setFormData({ ...formData, can_clean: e.target.checked })}
            style={{ cursor: "pointer" }}
          />
          {t("fields.canClean")}
        </label>
      </div>

      <div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "14px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={formData.can_mechanical}
            onChange={(e) => setFormData({ ...formData, can_mechanical: e.target.checked })}
            style={{ cursor: "pointer" }}
          />
          {t("fields.canMechanical")}
        </label>
        {canEditPricePermission && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "14px", cursor: "pointer" }}>
            <input
              type="checkbox"
              data-testid="staff-can-override-prices"
              checked={formData.role === "admin" || formData.can_override_prices}
              disabled={formData.role === "admin"}
              onChange={(e) => setFormData({ ...formData, can_override_prices: e.target.checked })}
              style={{ cursor: "pointer" }}
            />
            {t("fields.canOverridePrices")}
          </label>
        )}
        {canEditPricePermission && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "14px", cursor: "pointer" }}>
            <input
              type="checkbox"
              data-testid="staff-is-trainee"
              checked={formData.is_trainee === true}
              onChange={(e) => setFormData({ ...formData, is_trainee: e.target.checked })}
              style={{ cursor: "pointer" }}
            />
            {t("fields.isTrainee")}
          </label>
        )}
        {canEditPricePermission && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "14px", cursor: "pointer" }}>
            <input
              type="checkbox"
              data-testid="staff-can-handover"
              checked={formData.role === "admin" || formData.can_manage || formData.can_handover !== false}
              disabled={formData.role === "admin" || formData.can_manage}
              onChange={(e) => setFormData({ ...formData, can_handover: e.target.checked })}
              style={{ cursor: "pointer" }}
            />
            {t("fields.canHandover")}
          </label>
        )}
        {canEditPricePermission && (formData.role === "admin" || formData.can_manage) && (
          <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: "14px", cursor: "pointer" }}>
            <input
              type="checkbox"
              data-testid="staff-can-setup"
              checked={formData.role === "admin" || formData.can_setup !== false}
              disabled={formData.role === "admin" || !canEditSetup}
              onChange={(e) => setFormData({ ...formData, can_setup: e.target.checked })}
              style={{ cursor: "pointer", marginTop: 3 }}
            />
            <span>
              {t("fields.canSetup")}
              <span style={{ display: "block", fontSize: 12, color: "rgb(var(--text-secondary))" }}>{t("fields.canSetupHelp")}</span>
            </span>
          </label>
        )}
      </div>

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.phone")}
        </label>
        <input
          type="text"
          value={formData.phone}
          onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
          }}
        />
      </div>

      <div>
        <label htmlFor="staff-email" style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.email")}
        </label>
        <input
          id="staff-email"
          data-testid="staff-email"
          type="email"
          value={formData.email}
          onChange={(e) => setFormData({ ...formData, email: e.target.value })}
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
          }}
        />
      </div>

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.uploadPhoto")}
        </label>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={onFileUpload}
          disabled={isUploading}
          style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 }}
          tabIndex={-1}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isUploading}
          className="btn btn-secondary"
          style={{ fontSize: "14px", cursor: isUploading ? "not-allowed" : "pointer" }}
        >
          {t("fields.chooseFile")}
        </button>
        {isUploading && (
          <div style={{ fontSize: "12px", color: "rgb(var(--muted))", marginTop: 4 }}>
            {t("uploading")}
          </div>
        )}
        {uploadError && (
          <div style={{ fontSize: "12px", color: "rgb(var(--error))", marginTop: 4 }}>
            {uploadError}
          </div>
        )}
      </div>

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.photoUrl")}
        </label>
        <input
          type="text"
          value={formData.photo_url}
          onChange={(e) => setFormData({ ...formData, photo_url: e.target.value })}
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
          }}
        />
      </div>

      <div>
        <label style={{ display: "block", fontSize: "14px", marginBottom: 6 }}>
          {t("fields.notes")}
        </label>
        <textarea
          value={formData.notes}
          onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
          rows={4}
          style={{
            width: "100%",
            padding: "8px 12px",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
            fontSize: "14px",
            resize: "vertical",
          }}
        />
      </div>

      <div style={{ display: "flex", gap: "var(--space-3)", marginTop: "var(--space-2)" }}>
        <button
          onClick={onSave}
          disabled={isSaving}
          style={{
            padding: "10px 20px",
            background: "rgb(var(--brand))",
            color: "white",
            border: "none",
            borderRadius: "var(--radius)",
            cursor: isSaving ? "not-allowed" : "pointer",
            fontSize: "14px",
            opacity: isSaving ? 0.6 : 1,
          }}
        >
          {isSaving ? t("saving") : t("save")}
        </button>
        <button
          onClick={onCancel}
          disabled={isSaving}
          style={{
            padding: "10px 20px",
            background: "rgb(var(--border))",
            color: "rgb(var(--text))",
            border: "none",
            borderRadius: "var(--radius)",
            cursor: isSaving ? "not-allowed" : "pointer",
            fontSize: "14px",
          }}
        >
          {t("cancel")}
        </button>
      </div>
    </div>
  );
}
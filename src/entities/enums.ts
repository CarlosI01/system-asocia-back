// Generado automáticamente desde app_dev. No editar a mano.

export enum AuthRefreshStatus {
  ACTIVE = 'active',
  ROTATED = 'rotated',
  REVOKED = 'revoked',
  REUSED = 'reused',
  EXPIRED = 'expired',
}

export enum AuthSessionStatus {
  ACTIVE = 'active',
  REVOKED = 'revoked',
  EXPIRED = 'expired',
}

export enum AuthUserStatus {
  INVITED = 'invited',
  ACTIVE = 'active',
  LOCKED = 'locked',
  DISABLED = 'disabled',
}

export enum CoreMemberStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  WARNING = 'warning',
  SUSPENDED = 'suspended',
  WITHDRAWN = 'withdrawn',
  DECEASED = 'deceased',
  INACTIVO_LIQUIDADO = 'inactivo_liquidado',
}

export enum CreditApplicationStatus {
  DRAFT = 'draft',
  SUBMITTED = 'submitted',
  DOCUMENTS_REQUIRED = 'documents_required',
  EVALUATING = 'evaluating',
  RECOMMENDED = 'recommended',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  DISBURSEMENT_PENDING = 'disbursement_pending',
  ACTIVE = 'active',
  CLOSED = 'closed',
  CANCELLED = 'cancelled',
  PENDIENTE_COMITE = 'pendiente_comite',
  APROBADO_COMITE = 'aprobado_comite',
  APROBADO_PRESIDENCIA = 'aprobado_presidencia',
  DESEMBOLSADO = 'desembolsado',
  RECIBIDA_COMITE = 'recibida_comite',
  EN_REVISION_GERENCIA = 'en_revision_gerencia',
  APROBADA_GERENCIA = 'aprobada_gerencia',
  RECHAZADA_COMITE = 'rechazada_comite',
  RECHAZADA_GERENCIA = 'rechazada_gerencia',
  EN_REVISION_COMITE = 'en_revision_comite',
  PENDIENTE_FIRMA = 'pendiente_firma',
  POR_DESEMBOLSAR = 'por_desembolsar',
  RECHAZADO = 'rechazado',
}

export enum CreditInstallmentStatus {
  PENDING = 'pending',
  PARTIAL = 'partial',
  PAID = 'paid',
  OVERDUE = 'overdue',
  WAIVED = 'waived',
}

export enum CreditLoanStatus {
  PENDING_DISBURSEMENT = 'pending_disbursement',
  ACTIVE = 'active',
  OVERDUE = 'overdue',
  SETTLED = 'settled',
  CANCELLED = 'cancelled',
  WRITTEN_OFF = 'written_off',
}

export enum FinanceJournalStatus {
  DRAFT = 'draft',
  POSTED = 'posted',
  REVERSED = 'reversed',
}

export enum FinancePaymentStatus {
  PENDING_VERIFICATION = 'pending_verification',
  CONFIRMED = 'confirmed',
  REJECTED = 'rejected',
  REVERSED = 'reversed',
}

export enum GovernanceFineStatus {
  PROPOSED = 'proposed',
  PENDING_APPROVAL = 'pending_approval',
  APPROVED = 'approved',
  WAIVED = 'waived',
  PAID = 'paid',
  CANCELLED = 'cancelled',
}

export enum GovernanceMeetingStatus {
  DRAFT = 'draft',
  PUBLISHED = 'published',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
}

export enum InsuranceClaimStatus {
  SUBMITTED = 'submitted',
  VERIFYING = 'verifying',
  EVALUATING = 'evaluating',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  PAID = 'paid',
  CANCELLED = 'cancelled',
}

export enum InsuranceCoverageStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  EXPIRED = 'expired',
  LAPSED = 'lapsed',
  CANCELLED = 'cancelled',
}

export enum SavingsDueStatus {
  PENDING = 'pending',
  PARTIAL = 'partial',
  PAID = 'paid',
  OVERDUE = 'overdue',
  WAIVED = 'waived',
  CANCELLED = 'cancelled',
}

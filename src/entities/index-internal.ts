// Generado automáticamente. No editar a mano.

import { AuditEvent } from './audit/AuditEvent'
import { IdempotencyRequest } from './audit/IdempotencyRequest'
import { OutboxEvent } from './audit/OutboxEvent'
import { SecurityEvent } from './audit/SecurityEvent'
import { SensitiveAccessLog } from './audit/SensitiveAccessLog'
import { ExternalIdentity } from './auth/ExternalIdentity'
import { JwtRevocation } from './auth/JwtRevocation'
import { LoginAttempt } from './auth/LoginAttempt'
import { MfaFactor } from './auth/MfaFactor'
import { PasskeyCredential } from './auth/PasskeyCredential'
import { PasswordCredential } from './auth/PasswordCredential'
import { Permission } from './auth/Permission'
import { RecoveryChallenge } from './auth/RecoveryChallenge'
import { RefreshToken } from './auth/RefreshToken'
import { RolePermission } from './auth/RolePermission'
import { Role } from './auth/Role'
import { SecurityPolicy } from './auth/SecurityPolicy'
import { Session } from './auth/Session'
import { UserRoleAssignment } from './auth/UserRoleAssignment'
import { User } from './auth/User'
import { WebauthnChallenge } from './auth/WebauthnChallenge'
import { Association } from './core/Association'
import { MemberDocument } from './core/MemberDocument'
import { MemberLiquidation } from './core/MemberLiquidation'
import { MemberStatusEvent } from './core/MemberStatusEvent'
import { Member } from './core/Member'
import { PersonContact } from './core/PersonContact'
import { Person } from './core/Person'
import { PrivacyConsent } from './core/PrivacyConsent'
import { SystemConfiguration } from './core/SystemConfiguration'
import { ApplicationDecision } from './credit/ApplicationDecision'
import { ApplicationDocumentRequest } from './credit/ApplicationDocumentRequest'
import { ApplicationDocument } from './credit/ApplicationDocument'
import { ApplicationGuarantor } from './credit/ApplicationGuarantor'
import { ApplicationRecommendation } from './credit/ApplicationRecommendation'
import { ApplicationStatusEvent } from './credit/ApplicationStatusEvent'
import { CreditPolicyVersion } from './credit/CreditPolicyVersion'
import { CreditProduct } from './credit/CreditProduct'
import { EligibilityEvaluation } from './credit/EligibilityEvaluation'
import { InterestAccrual } from './credit/InterestAccrual'
import { LoanApplication } from './credit/LoanApplication'
import { LoanInstallment } from './credit/LoanInstallment'
import { LoanRestructure } from './credit/LoanRestructure'
import { Loan } from './credit/Loan'
import { PaymentExtensionRequest } from './credit/PaymentExtensionRequest'
import { FileAccessGrant } from './documents/FileAccessGrant'
import { File } from './documents/File'
import { CashAccount } from './finance/CashAccount'
import { AdminExpenseMovement } from './finance/AdminExpenseMovement'
import { Disbursement } from './finance/Disbursement'
import { ExpenseRequest } from './finance/ExpenseRequest'
import { Fund } from './finance/Fund'
import { JournalEntry } from './finance/JournalEntry'
import { JournalLine } from './finance/JournalLine'
import { LedgerAccount } from './finance/LedgerAccount'
import { PaymentAllocation } from './finance/PaymentAllocation'
import { PaymentReceipt } from './finance/PaymentReceipt'
import { ProfitDistributionAllocation } from './finance/ProfitDistributionAllocation'
import { ProfitDistributionBatch } from './finance/ProfitDistributionBatch'
import { PeriodClosing } from './finance/PeriodClosing'
import { ReconciliationLine } from './finance/ReconciliationLine'
import { Reconciliation } from './finance/Reconciliation'
import { Activity } from './governance/Activity'
import { ActivityAssignee } from './governance/ActivityAssignee'
import { AnnouncementRead } from './governance/AnnouncementRead'
import { Announcement } from './governance/Announcement'
import { AttendanceRecord } from './governance/AttendanceRecord'
import { BoardAssignment } from './governance/BoardAssignment'
import { BoardTerm } from './governance/BoardTerm'
import { FinePolicy } from './governance/FinePolicy'
import { Fine } from './governance/Fine'
import { MeetingAgreement } from './governance/MeetingAgreement'
import { MeetingDocument } from './governance/MeetingDocument'
import { MeetingInvitee } from './governance/MeetingInvitee'
import { MeetingJustification } from './governance/MeetingJustification'
import { MeetingMinute } from './governance/MeetingMinute'
import { MeetingRespons } from './governance/MeetingRespons'
import { Meeting } from './governance/Meeting'
import { Beneficiary } from './insurance/Beneficiary'
import { BenefitClaim } from './insurance/BenefitClaim'
import { ClaimDocument } from './insurance/ClaimDocument'
import { ClaimPayout } from './insurance/ClaimPayout'
import { ClaimStatusEvent } from './insurance/ClaimStatusEvent'
import { CoveredLoan } from './insurance/CoveredLoan'
import { MemberCoverage } from './insurance/MemberCoverage'
import { PremiumObligation } from './insurance/PremiumObligation'
import { ProgramVersion } from './insurance/ProgramVersion'
import { Program } from './insurance/Program'
import { MemberNotification } from './notifications/MemberNotification'
import { MemberPreference } from './notifications/MemberPreference'
import { ContributionDue } from './savings/ContributionDue'
import { ContributionMissEvent } from './savings/ContributionMissEvent'
import { ContributionPlan } from './savings/ContributionPlan'
import { MemberSavingsAccount } from './savings/MemberSavingsAccount'
import { SavingsEntry } from './savings/SavingsEntry'

export const entities = [
  AuditEvent,
  IdempotencyRequest,
  OutboxEvent,
  SecurityEvent,
  SensitiveAccessLog,
  ExternalIdentity,
  JwtRevocation,
  LoginAttempt,
  MfaFactor,
  PasskeyCredential,
  PasswordCredential,
  Permission,
  RecoveryChallenge,
  RefreshToken,
  RolePermission,
  Role,
  SecurityPolicy,
  Session,
  UserRoleAssignment,
  User,
  WebauthnChallenge,
  Association,
  MemberDocument,
  MemberLiquidation,
  MemberStatusEvent,
  Member,
  PersonContact,
  Person,
  PrivacyConsent,
  SystemConfiguration,
  ApplicationDecision,
  ApplicationDocumentRequest,
  ApplicationDocument,
  ApplicationGuarantor,
  ApplicationRecommendation,
  ApplicationStatusEvent,
  CreditPolicyVersion,
  CreditProduct,
  EligibilityEvaluation,
  InterestAccrual,
  LoanApplication,
  LoanInstallment,
  LoanRestructure,
  Loan,
  PaymentExtensionRequest,
  FileAccessGrant,
  File,
  CashAccount,
  AdminExpenseMovement,
  Disbursement,
  ExpenseRequest,
  Fund,
  JournalEntry,
  JournalLine,
  LedgerAccount,
  PaymentAllocation,
  PaymentReceipt,
  ProfitDistributionAllocation,
  ProfitDistributionBatch,
  PeriodClosing,
  ReconciliationLine,
  Reconciliation,
  Activity,
  ActivityAssignee,
  AnnouncementRead,
  Announcement,
  AttendanceRecord,
  BoardAssignment,
  BoardTerm,
  FinePolicy,
  Fine,
  MeetingAgreement,
  MeetingDocument,
  MeetingInvitee,
  MeetingJustification,
  MeetingMinute,
  MeetingRespons,
  Meeting,
  Beneficiary,
  BenefitClaim,
  ClaimDocument,
  ClaimPayout,
  ClaimStatusEvent,
  CoveredLoan,
  MemberCoverage,
  PremiumObligation,
  ProgramVersion,
  Program,
  MemberNotification,
  MemberPreference,
  ContributionDue,
  ContributionMissEvent,
  ContributionPlan,
  MemberSavingsAccount,
  SavingsEntry,
]

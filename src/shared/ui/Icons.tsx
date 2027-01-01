import type { SVGProps } from 'react';
import {
  LayoutDashboard,
  CreditCard,
  FileText,
  ScrollText,
  Calendar,
  ClipboardCheck,
  Settings,
  GraduationCap,
  BarChart3,
  RefreshCw,
  LogOut,
  Menu,
  ListChecks,
  BookOpen,
  QrCode,
} from 'lucide-react';

const defaultProps = { size: 20, strokeWidth: 1.5 };

type IconProps = SVGProps<SVGSVGElement> & { className?: string };

export const QrIcon = (p: IconProps) => <QrCode {...defaultProps} {...p} />;
export const DashboardIcon = (p: IconProps) => <LayoutDashboard {...defaultProps} {...p} />;
export const IdCardIcon = (p: IconProps) => <CreditCard {...defaultProps} {...p} />;
export const ExamIcon = (p: IconProps) => <FileText {...defaultProps} {...p} />;
export const CalendarIcon = (p: IconProps) => <Calendar {...defaultProps} {...p} />;
export const GradingIcon = (p: IconProps) => <ClipboardCheck {...defaultProps} {...p} />;
export const SettingsIcon = (p: IconProps) => <Settings {...defaultProps} {...p} />;
export const PracticalIcon = (p: IconProps) => <GraduationCap {...defaultProps} {...p} />;
export const ReportIcon = (p: IconProps) => <BarChart3 {...defaultProps} {...p} />;
export const SyncIcon = (p: IconProps) => <RefreshCw {...defaultProps} {...p} />;
export const LogoutIcon = (p: IconProps) => <LogOut {...defaultProps} {...p} />;
export const MenuIcon = (p: IconProps) => <Menu {...defaultProps} {...p} />;
export const LessonIcon = (p: IconProps) => <BookOpen {...defaultProps} {...p} />;
export const RegulationIcon = (p: IconProps) => <ScrollText {...defaultProps} {...p} />;
export const QuestionBankIcon = (p: IconProps) => <ListChecks {...defaultProps} {...p} />;

import StaffShell from '@/components/staff/StaffShell'
import OutboxAutoSync from '@/components/staff/OutboxAutoSync'
import OfflinePagesSync from '@/components/staff/OfflinePagesSync'

export default function StaffLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <StaffShell><OutboxAutoSync /><OfflinePagesSync />{children}</StaffShell>;
}

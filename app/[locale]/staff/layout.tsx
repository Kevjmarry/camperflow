import StaffShell from '@/components/staff/StaffShell'
import OutboxAutoSync from '@/components/staff/OutboxAutoSync'

export default function StaffLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <StaffShell><OutboxAutoSync />{children}</StaffShell>;
}

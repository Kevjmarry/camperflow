import StaffShell from '@/components/staff/StaffShell'
import OutboxAutoSync from '@/components/staff/OutboxAutoSync'
import OfflinePagesSync from '@/components/staff/OfflinePagesSync'
import { TEXT_SIZE_BOOT } from '@/lib/ui/textSize'

export default function StaffLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>
    {/* Saved text size is set before the first paint, so the page doesn't jump. */}
    <script dangerouslySetInnerHTML={{ __html: TEXT_SIZE_BOOT }} />
    <StaffShell><OutboxAutoSync /><OfflinePagesSync />{children}</StaffShell>
  </>;
}

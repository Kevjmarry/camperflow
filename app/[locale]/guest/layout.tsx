import GuestHeader from '@/components/guest/GuestHeader'
import GuestPageContainer from '@/components/guest/GuestPageContainer'
import GuestOfflineSync from '@/components/guest/GuestOfflineSync'
import GuestOfflineBar from '@/components/guest/GuestOfflineBar'

export const metadata = {
  title: 'Guest Portal',
  description: 'Guest access portal',
}

export default function GuestLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <>
      <GuestHeader />
      <GuestOfflineSync />
      <GuestPageContainer>
        <GuestOfflineBar />
        {children}
      </GuestPageContainer>
    </>
  )
}

import GuestHeader from '@/components/guest/GuestHeader'
import GuestPageContainer from '@/components/guest/GuestPageContainer'
import GuestOfflineSync from '@/components/guest/GuestOfflineSync'
import GuestOfflineBar from '@/components/guest/GuestOfflineBar'
import CopyrightLine from '@/components/legal/CopyrightLine'
import { getTranslations } from 'next-intl/server'

export const metadata = {
  title: 'Guest Portal',
  description: 'Guest access portal',
}

export default async function GuestLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}) {
  // The guest layout is shared by every locale: translate with the URL's locale, not a cached default.
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'copyright' })
  return (
    <>
      <GuestHeader />
      <GuestOfflineSync />
      <GuestPageContainer>
        <GuestOfflineBar />
        {children}
      </GuestPageContainer>
      <CopyrightLine text={t('notice', { year: 2026 })} />
    </>
  )
}

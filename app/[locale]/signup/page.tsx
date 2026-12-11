import { redirect } from 'next/navigation'
import SignupClient from './SignupClient'
import { isPlanKey } from '@/lib/billing/catalog'

export default async function SignupPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>
  searchParams: Promise<{ session_id?: string; plan?: string }>
}) {
  const { locale } = await params
  const { session_id, plan } = await searchParams

  // Stripe checkout success URLs sometimes land here instead of /{locale}/staff/signup.
  // Redirect transparently so the paid signup flow runs correctly.
  if (session_id) {
    redirect(`/${locale}/staff/signup?session_id=${encodeURIComponent(session_id)}`)
  }

  // ?plan=core from the website's pricing buttons: the plan picker starts on it (160).
  return <SignupClient plan={isPlanKey(plan) ? plan : null} />
}

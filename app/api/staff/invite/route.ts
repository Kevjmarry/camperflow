import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { isSupportSession } from '@/lib/staff/supportGuard'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { email: rawEmail, profile_id, locale: rawLocale } = body

    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
    const locale =
      rawLocale && typeof rawLocale === 'string' && rawLocale.trim()
        ? rawLocale.trim()
        : 'en'

    if (!email || !profile_id) {
      return NextResponse.json(
        { error: 'Missing required fields: email and profile_id' },
        { status: 400 }
      )
    }

    const siteUrl =
      process.env.NODE_ENV === 'development'
        ? (process.env.NEXT_PUBLIC_SITE_URL || request.headers.get('origin') || 'http://localhost:3000')
        : (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || '')

    if (process.env.NODE_ENV !== 'development' && !siteUrl) {
      return NextResponse.json(
        { error: 'Server configuration error: site URL not configured' },
        { status: 500 }
      )
    }

    const supabase = await createServerClient()

    // Verify the calling user is authenticated
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await isSupportSession(supabase, user.id)) {
      return NextResponse.json({ error: 'support_not_allowed' }, { status: 403 })
    }

    // Get caller's profile to check permissions
    const { data: callerProfile, error: callerError } = await supabase
      .from('staff_profiles')
      .select('company_id, role, can_manage')
      .eq('auth_user_id', user.id).eq('active', true) /* switched-off staff can't use this (audit 2026-12-27) */
      .single()

    if (callerError || !callerProfile) {
      return NextResponse.json({ error: 'Caller profile not found' }, { status: 403 })
    }

    if (callerProfile.role !== 'admin' && !callerProfile.can_manage) {
      return NextResponse.json(
        { error: 'Insufficient permissions to send invitations' },
        { status: 403 }
      )
    }

    const { data: company } = await supabase
      .from('companies')
      .select('over_limit')
      .eq('id', callerProfile.company_id)
      .single()

    if (company?.over_limit) {
      return NextResponse.json({ error: 'over_limit' }, { status: 402 })
    }

    // Verify the target profile exists and belongs to the same company
    const { data: targetProfile, error: targetError } = await supabase
      .from('staff_profiles')
      .select('company_id, auth_user_id, email, role, can_manage, can_setup')
      .eq('profile_id', profile_id)
      .single()

    if (targetError || !targetProfile) {
      return NextResponse.json({ error: 'Target profile not found' }, { status: 404 })
    }

    if (targetProfile.company_id !== callerProfile.company_id) {
      return NextResponse.json(
        { error: 'Profile belongs to a different company' },
        { status: 403 }
      )
    }

    // 253: a profile with set-up rights and no stored email would get its login from the email in
    // this request, so only someone who has set-up rights too may invite it.
    if (!(typeof targetProfile.email === 'string' && targetProfile.email.trim())
        && (targetProfile.role === 'admin' || (targetProfile.can_manage === true && targetProfile.can_setup !== false))) {
      const { data: callerCanSetup } = await supabase.rpc('current_staff_can_setup')
      if (callerCanSetup !== true) {
        return NextResponse.json({ error: 'Insufficient permissions to send invitations' }, { status: 403 })
      }
    }

    // Use the service role client for admin operations
    const adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    // If already linked to an auth user → generate a recovery link using the auth user's email
    if (targetProfile.auth_user_id !== null) {
      const { data: authUserData, error: authUserError } =
        await adminClient.auth.admin.getUserById(targetProfile.auth_user_id)

      if (authUserError || !authUserData?.user) {
        return NextResponse.json(
          { error: 'Failed to retrieve linked auth user' },
          { status: 500 }
        )
      }

      const authUserEmail = authUserData.user.email

      if (!authUserEmail) {
        return NextResponse.json(
          { error: 'Linked auth user has no email address' },
          { status: 500 }
        )
      }

      // Kevin 2026-12-31 (Grace): invited but never signed in, so the resend finishes the invite
      // on the invite page (sets the password, checks the profile) instead of a plain reset.
      const neverSignedIn = !authUserData.user.last_sign_in_at
      const redirectTo = neverSignedIn
        ? `${siteUrl || 'https://app.camperflow.io'}/${locale}/staff/invite/accept?profile_id=${profile_id}`
        : `${siteUrl || 'https://app.camperflow.io'}/${locale}/staff/reset`

      const { error: recoveryError } =
        await adminClient.auth.resetPasswordForEmail(authUserEmail, { redirectTo })

      if (recoveryError) {
        console.error("Recovery email error:", recoveryError)
        return NextResponse.json({ error: recoveryError.message }, { status: 500 })
      }

      return NextResponse.json({ success: true, mode: 'recovery' })
    }

    // auth_user_id is null → send invite email
    // Validate that the request email matches the profile email (case-insensitive)
    const profileEmail =
      typeof targetProfile.email === 'string' ? targetProfile.email.trim().toLowerCase() : null

    if (profileEmail && profileEmail !== email) {
      return NextResponse.json(
        { error: 'Request email does not match the profile email' },
        { status: 400 }
      )
    }

    // Use the profile's stored email if available, otherwise fall back to request email
    const inviteEmail = profileEmail ?? email

    const redirectTo = `${siteUrl || 'https://app.camperflow.io'}/${locale}/staff/invite/accept?profile_id=${profile_id}`

    const { data: inviteData, error: inviteError } =
      await adminClient.auth.admin.inviteUserByEmail(inviteEmail, { redirectTo })

    if (inviteError) {
      return NextResponse.json({ error: inviteError.message }, { status: 500 })
    }

    const invitedUserId = inviteData.user?.id

    if (!invitedUserId) {
      return NextResponse.json(
        { error: 'Failed to retrieve invited user ID' },
        { status: 500 }
      )
    }

    // Link auth user to staff profile only where auth_user_id is still NULL
    const { data: updatedRows, error: updateError } = await adminClient
      .from('staff_profiles')
      .update({ auth_user_id: invitedUserId })
      .eq('profile_id', profile_id)
      .is('auth_user_id', null)
      .select('profile_id')

    if (updateError) {
      // Rollback: delete the auth user we just created so it doesn't sit orphaned
      await adminClient.auth.admin.deleteUser(invitedUserId).catch((cleanupErr) => {
        console.error('[invite] failed to clean up orphaned auth user', invitedUserId, cleanupErr)
      })
      return NextResponse.json({ error: updateError.message }, { status: 500 })
    }

    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json(
        { error: 'Profile was already linked to an account' },
        { status: 409 }
      )
    }

    const { error: metaError } = await adminClient.auth.admin.updateUserById(invitedUserId, {
      app_metadata: { company_id: targetProfile.company_id },
    })
    if (metaError) {
      console.error('[invite] failed to set app_metadata.company_id user=%s error=%s', invitedUserId, metaError.message)
      const { error: unlinkErr } = await adminClient
        .from('staff_profiles')
        .update({ auth_user_id: null })
        .eq('profile_id', profile_id)
        .eq('auth_user_id', invitedUserId)
      if (unlinkErr) {
        console.error('[invite] failed to unlink profile during metadata rollback', unlinkErr)
      }
      await adminClient.auth.admin.deleteUser(invitedUserId).catch((cleanupErr) => {
        console.error('[invite] failed to delete auth user during metadata rollback', cleanupErr)
      })
      return NextResponse.json(
        { error: 'Failed to configure account permissions; invite has been rolled back' },
        { status: 500 }
      )
    }

    return NextResponse.json({ success: true, mode: 'invite', user_id: invitedUserId })
  } catch (error) {
    console.error('Invite route error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
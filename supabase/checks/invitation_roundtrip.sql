-- Read-only. No real invitations or stored tokens are used.
select extensions.pgp_sym_decrypt(
  extensions.pgp_sym_encrypt(
    'pilot invitation check'::text,
    private.invitation_key(),
    'cipher-algo=aes256'
  ),
  private.invitation_key()
) = 'pilot invitation check' as roundtrip_ok;

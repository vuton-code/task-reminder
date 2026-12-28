"""Synthetic Vault view contract. No production secrets or token values in reports."""
import psycopg


def check_tokens(db, actor, check, denied, project, manager, owner, session):
    denied('no direct token retrieval', 'select private.draft_token(null)')
    denied('no direct key access', 'select private.invitation_key()')
    denied('no invitation reads', 'select * from private.invitations')
    db.execute('reset role')
    with db.transaction():
        db.execute("""create schema vault;
            create table vault.decrypted_secrets(name text, decrypted_secret text);
            insert into vault.decrypted_secrets values
              ('pilot_invitation_v1',encode(extensions.gen_random_bytes(32),'hex'))""")
        def value(sql, *args):
            return db.execute(sql, args).fetchone()[0]

        def delegate(enabled):
            db.execute("""update public.memberships set role='manager',can_invite=%s
                where project_id=%s and user_id=%s""", (enabled, project, manager))

        def issue():
            return value("select private.issue_invitation(%s,'guest@example.test')", project)

        def draft():
            return value('select private.draft_token(%s)', invitation)

        delegate(True)
        invitation = issue()
        token = draft()
        check('random independent drafts', len(token)==64 and token!=value(
            'select private.draft_token(%s)', issue()))
        check('digest resolves original', value('select private.invitation_id(%s)', token)==invitation)
        check('unknown token rejected', value('select private.invitation_id(%s)', '0'*64) is None)
        check('ciphertext excludes plaintext', value("""select position(convert_to(%s,'UTF8')
            in encrypted_token)=0 from private.invitations where id=%s""", token, invitation))
        delegate(False)
        check('delegation revoked', draft() is None)
        actor(owner, session)
        check('no direct Vault reads', not value("select has_schema_privilege(current_user,'vault','usage')"))
        db.execute('reset role')
        check('owner recovers same draft', draft()==token)
        db.execute("update private.invitations set status='cancelled' where id=%s", (invitation,))
        check('cancelled draft inaccessible', draft() is None)
        db.execute("""update private.invitations set status='pending',
            created_at=now()-interval '168 hours', expires_at=now() where id=%s""", (invitation,))
        check('expired draft inaccessible', draft() is None)
        db.execute('delete from vault.decrypted_secrets')
        try:
            with db.transaction():
                issue()
        except psycopg.errors.RaiseException as exc:
            check('missing key fails closed', exc.diag.message_primary=='Invitation key unavailable')
        else:
            raise AssertionError('issued without key')
        raise psycopg.Rollback()

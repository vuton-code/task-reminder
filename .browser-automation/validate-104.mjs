const name='Invitation Journey 104';
export function valid(d,invitation,email){
  return !!d && d.invitation_id===invitation && d.project_name===name &&
    d.recipient_email===email && typeof d.inviter_name==='string' && !!d.inviter_name &&
    /^[a-f0-9]{64}$/.test(d.token) && Date.parse(d.expires_at)-Date.parse(d.created_at)===604800000;
}

// Better Auth may create an account or send a sign-in link only for an invited email: an Indago portal member,
// or an active CICE member. A CICE-only account has no indago.members row, so it never reaches portal data.
export async function isInvited(pool, email) {
  const { rows } = await pool.query(`SELECT 1 FROM indago.members WHERE email = lower($1)
    UNION ALL SELECT 1 FROM cice.members WHERE email = lower($1) AND active LIMIT 1`, [email]);
  return rows.length > 0;
}

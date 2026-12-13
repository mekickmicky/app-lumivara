function gameAutoDesired(profile) {
  return profile?.gameAutoEnabled === true;
}

function setGameAutoDesired(profile, enabled) {
  if (!profile || typeof profile !== 'object') throw new TypeError('account-profile-required');
  profile.gameAutoEnabled = enabled === true;
  return profile.gameAutoEnabled;
}

module.exports = { gameAutoDesired, setGameAutoDesired };

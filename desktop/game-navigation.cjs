function classifyGameNavigation(url, isAllowedGameUrl, isAllowedAuthUrl) {
  if (url === 'about:blank') return 'bootstrap';
  if (isAllowedGameUrl(url)) return 'game';
  if (isAllowedAuthUrl(url)) return 'auth';
  return 'blocked';
}

function handleGameDidNavigate(url, { isAllowedGameUrl, isAllowedAuthUrl, onBlocked, onAuth }) {
  const kind = classifyGameNavigation(url, isAllowedGameUrl, isAllowedAuthUrl);
  if (kind === 'blocked') onBlocked?.();
  if (kind === 'auth') onAuth?.();
  return kind;
}

module.exports = { classifyGameNavigation, handleGameDidNavigate };

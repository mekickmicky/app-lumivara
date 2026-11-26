const DRAWER_RAIL_WIDTH = 50;
const DRAWER_OPEN_WIDTH = 370;

function drawerBounds(gameViewport, expanded) {
  const gameWidth = Math.round(gameViewport.width);
  const railRight = Math.round(gameViewport.x) + gameWidth + DRAWER_RAIL_WIDTH;
  const width = expanded
    ? Math.min(DRAWER_OPEN_WIDTH, Math.max(DRAWER_RAIL_WIDTH, Math.round((gameWidth + DRAWER_RAIL_WIDTH) * 0.7)))
    : DRAWER_RAIL_WIDTH;
  return {
    x: railRight - width,
    y: Math.round(gameViewport.y),
    width,
    height: Math.round(gameViewport.height),
  };
}

module.exports = { DRAWER_RAIL_WIDTH, drawerBounds };

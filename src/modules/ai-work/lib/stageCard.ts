/**
 * What a sub-agent's card does with its rows, as plain decisions: everything
 * the agent did stays on show until the person folds the card.
 */
/**
 * Whether the card shows its rows. Always open by default, working or done:
 * the card is the agent's stage. After the first click on the header, only
 * the person decides.
 */
export function stageOpen(toggled: boolean, userOpen: boolean): boolean {
  return toggled ? userOpen : true;
}

/**
 * What the rows' body does when the stage changes. The card reads newest on
 * top, so a new row lands at the start of the body: the view goes back to it
 * while following, and someone reading further down keeps their place.
 */
export function onStageRows(follow: boolean, open: boolean): "start" | "stay" {
  return open && follow ? "start" : "stay";
}

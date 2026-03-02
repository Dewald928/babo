/**
 * Weapon max ranges in world units. Must match server constants in
 * spacetimedb/src/index.ts (SHOTGUN_MAX_RANGE, MACHINE_GUN_MAX_RANGE, SNIPER_MAX_RANGE).
 * Used so client bullet visuals travel exactly as far as the server raycast can hit.
 */
export const SHOTGUN_MAX_RANGE = 200;
export const MACHINE_GUN_MAX_RANGE = 400;
export const SNIPER_MAX_RANGE = 1000;

export function getWeaponMaxRange(weaponType: string): number {
  switch (weaponType) {
    case "shotgun":
      return SHOTGUN_MAX_RANGE;
    case "sniper":
      return SNIPER_MAX_RANGE;
    default:
      return MACHINE_GUN_MAX_RANGE;
  }
}

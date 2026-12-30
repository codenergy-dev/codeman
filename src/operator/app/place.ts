import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { VaultError } from "../errors.ts";
import { type Place, placeIn } from "../place.ts";
import { type AppIdentity, builtIdentity } from "./identity.ts";

/**
 * The place of the Mac app's vault: the vault and the log in the app's container, and the socket
 * where the app's CLI reaches it. See docs/operator/mac-app.md#where-things-are.
 *
 * The home directory comes from the system's list of users, as for a clone. In the sandbox, `HOME`
 * is the container of the program that runs, which for the CLI is not the app's.
 */
export function appPlace(): Place {
  return appPlaceIn(userInfo().homedir, builtIdentity());
}

export function appPlaceIn(home: string, { id, group }: AppIdentity): Place {
  if (!isAbsolute(home)) {
    throw new VaultError("unsupported", "The system gives this user no home directory.");
  }
  const data = join(home, "Library", "Containers", id, "Data");
  const door =
    group === null ? join(data, "run") : join(home, "Library", "Group Containers", group, "run");
  const place = placeIn(join(data, "Library", "Application Support", "Codeman"));
  return { ...place, run: door, socket: join(door, "broker.sock") };
}

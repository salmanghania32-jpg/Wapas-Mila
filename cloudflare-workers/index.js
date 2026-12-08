import { handleRequest } from "./app.js";

export default { fetch: handleRequest };
export { apiRouteInventory } from "./app.js";
export {
  FirebaseRestAdapter,
  FirestoreFieldValue,
  FirestoreTimestamp
} from "./firebase-rest.js";

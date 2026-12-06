import { Greeting } from "../../components/Greeting";
import { HomePlaceholder } from "../../components/HomePlaceholder";
import { getConfig } from "../../lib/config";
import { requireSession } from "../../lib/session";


export default async function PatientHome() {
  const session = await requireSession("patient");
  return (
    <>
      <Greeting displayName={session.displayName} previousLoginAt={session.previousLoginAt} timeZone={getConfig().APP_TIME_ZONE} />
      <HomePlaceholder>התור הקרוב והסיכום האחרון יופיעו כאן בשלבים הבאים.</HomePlaceholder>
    </>
  );
}

import { Greeting } from "../../components/Greeting";
import { HomePlaceholder } from "../../components/HomePlaceholder";
import { getConfig } from "../../lib/config";
import { requireSession } from "../../lib/session";


export default async function TherapistHome() {
  const session = await requireSession("therapist");
  return (
    <>
      <Greeting displayName={session.displayName} previousLoginAt={session.previousLoginAt} timeZone={getConfig().APP_TIME_ZONE} />
      <HomePlaceholder>הפגישה הבאה וסיכום השבוע יופיעו כאן בשלבים הבאים.</HomePlaceholder>
    </>
  );
}

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Automatic sending is permanently off (SAFETY.autoSendAllowed). */
export function AutoSendPanel() {
  return (
    <Card id="autosend">
      <CardHeader>
        <CardTitle>Automatic sending</CardTitle>
        <CardDescription>Permanently off. You personally review and send every email, Instagram DM and WhatsApp message.</CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        The app prepares messages and drafts; nothing is ever sent, replied to or followed up automatically. Switching this on would need a code
        change (<code>SAFETY.autoSendAllowed</code>), not a setting.
      </CardContent>
    </Card>
  );
}

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Copy, FileUp, Mail, RotateCcw, Send, Trash2, Trophy, UserPlus } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/api-error";
import { formatNairobi } from "@/lib/datetime";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

type CatLink = {
  id: number; studentId: number; name: string; email: string; regNumber: string | null; link: string;
  sentAt: string | null; sendStatus: string | null; firstOpenedAt: string | null; revokedAt: string | null;
  lockedUntil: string | null; attemptStatus: string; resultsSentAt: string | null; resultsReleased: boolean;
};
type PreviewRow = { line: number; name: string; email: string; regNumber: string; error?: string };

const post = async (url: string, body?: unknown) => (await apiRequest("POST", url, body)).json();

function statusBadge(link: CatLink) {
  if (link.revokedAt) return <Badge variant="outline" className="text-muted-foreground">Switched off</Badge>;
  if (link.attemptStatus === "submitted") return <Badge className="bg-green-600 hover:bg-green-600">Submitted</Badge>;
  if (link.attemptStatus === "in_progress") return <Badge className="bg-blue-600 hover:bg-blue-600">Writing</Badge>;
  if (link.lockedUntil && new Date(link.lockedUntil) > new Date()) return <Badge variant="destructive">Locked (wrong reg no.)</Badge>;
  if (link.firstOpenedAt) return <Badge variant="secondary">Opened</Badge>;
  if (link.sendStatus === "failed") return <Badge variant="destructive">Email failed</Badge>;
  if (link.sentAt) return <Badge variant="secondary">Emailed</Badge>;
  return <Badge variant="outline">Not sent</Badge>;
}

/**
 * Pay-per-CAT: paste the students who paid for this CAT, then email each their own link.
 * They open it, type their registration number and go straight into this exam (no portal account).
 */
export function CatLinksTab({ examId }: { examId: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const key = [`/api/admin/exams/${examId}/cat-links`];
  const { data: links = [], isLoading } = useQuery<CatLink[]>({ queryKey: key });
  const [text, setText] = useState("");
  const [sendNow, setSendNow] = useState(true);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [columns, setColumns] = useState<{ email: string; regNumber: string; name: string } | null>(null);
  const [fileName, setFileName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ id: number; value: string } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmClear, setConfirmClear] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const onError = (e: unknown) => toast({ title: "Couldn't do that", description: apiErrorMessage(e), variant: "destructive" });

  const check = useMutation({
    mutationFn: (content?: string) => post(`/api/admin/exams/${examId}/cat-links/preview`, { text: content ?? text }),
    onSuccess: (data) => { setPreview(data.rows); setColumns(data.columns); },
    onError,
  });
  const add = useMutation({
    mutationFn: () => post(`/api/admin/exams/${examId}/cat-links`, { text, send: sendNow }),
    onSuccess: (data) => {
      toast({ title: `${data.added} student${data.added === 1 ? "" : "s"} added`, description: sendNow ? `${data.sent} link email${data.sent === 1 ? "" : "s"} sent.` : "Links are ready to send." });
      setText(""); setPreview(null); setFileName(""); refresh();
    },
    onError,
  });
  const send = useMutation({
    mutationFn: (linkIds?: number[]) => post(`/api/admin/exams/${examId}/cat-links/send`, linkIds ? { linkIds } : {}),
    onSuccess: (data) => {
      toast({ title: data.sent || data.failed ? `${data.sent} sent${data.failed ? `, ${data.failed} failed` : ""}` : "Everyone already has their link" });
      refresh();
    },
    onError,
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: number; regNumber?: string; revoked?: boolean; unlock?: boolean }) =>
      apiRequest("PATCH", `/api/admin/cat-links/${id}`, body).then((r) => r.json()),
    onSuccess: () => { setEditing(null); refresh(); },
    onError,
  });

  const emailResults = useMutation({
    mutationFn: (linkIds?: number[]) => post(`/api/admin/exams/${examId}/cat-links/results-email`, linkIds ? { linkIds } : {}),
    onSuccess: (data) => {
      toast({ title: data.sent || data.failed ? `Results link sent to ${data.sent}${data.failed ? `, ${data.failed} failed` : ""}` : "No one to email", description: data.sent || data.failed ? undefined : "Only students who have submitted get a results email." });
      refresh();
    },
    onError,
  });
  const clear = useMutation({
    mutationFn: (linkIds: number[]) => post(`/api/admin/exams/${examId}/cat-links/clear`, { linkIds }),
    onSuccess: (data) => {
      toast({ title: `${data.cleared} student${data.cleared === 1 ? "" : "s"} cleared`, description: "Their links, answers and marks for this CAT are deleted." });
      setSelected(new Set()); setConfirmClear(false); refresh();
      queryClient.invalidateQueries({ queryKey: ["/api/exams", examId] });
    },
    onError,
  });

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? links.filter((l) => `${l.name} ${l.email} ${l.regNumber ?? ""}`.toLowerCase().includes(q)) : links;
  }, [links, search]);
  const unsent = links.filter((l) => !l.revokedAt && (!l.sentAt || l.sendStatus === "failed")).length;
  const counts = {
    total: links.filter((l) => !l.revokedAt).length,
    submitted: links.filter((l) => !l.revokedAt && l.attemptStatus === "submitted").length,
  };
  const goodRows = preview?.filter((r) => !r.error).length ?? 0;
  const picked = links.filter((l) => selected.has(l.id));
  const allPicked = visible.length > 0 && visible.every((l) => selected.has(l.id));
  const toggle = (id: number) => setSelected((old) => { const next = new Set(old); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const toggleAll = () => setSelected(allPicked ? new Set() : new Set(visible.map((l) => l.id)));
  const resultsWaiting = links.filter((l) => !l.revokedAt && l.attemptStatus === "submitted" && !l.resultsSentAt).length;
  const released = !!links[0]?.resultsReleased;

  const loadFile = async (file?: File) => {
    if (!file) return;
    if (file.size > 2_000_000) { toast({ title: "That file is too big", description: "Use a CSV of up to 1,000 students.", variant: "destructive" }); return; }
    const content = await file.text();
    setText(content); setFileName(file.name); setPreview(null);
    check.mutate(content);
  };

  const copy = async (link: CatLink) => {
    await navigator.clipboard.writeText(link.link);
    toast({ title: "Link copied", description: `Only ${link.name.split(" ")[0]} can use it: it asks for their reg number.` });
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><UserPlus className="w-4 h-4" />Add students who paid for this CAT</CardTitle>
          <CardDescription>
            Upload the CSV from your form (File → Download → CSV in Google Sheets), or paste the rows. It needs a name, an email
            and a registration number per student; other columns are ignored. Each student gets their own link that opens only this CAT, while it's open, after they type their reg number.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <input ref={fileInput} type="file" accept=".csv,.tsv,.txt,text/csv" className="hidden" data-testid="input-cat-csv"
              onChange={(e) => { loadFile(e.target.files?.[0]); e.target.value = ""; }} />
            <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}><FileUp className="w-3.5 h-3.5 mr-1" />Upload CSV</Button>
            <span className="text-xs text-muted-foreground">{fileName ? `${fileName} loaded` : "or paste rows below"}</span>
          </div>
          <Textarea
            value={text} rows={6} placeholder={"Jane Wanjiru, jane@students.uonbi.ac.ke, H31/12345/2023\nBrian Otieno\tbrian@gmail.com\tH31/23456/2023"}
            onChange={(e) => { setText(e.target.value); setPreview(null); setFileName(""); }} className="font-mono text-xs" data-testid="textarea-cat-students"
          />
          {preview && (
            <p className="text-xs text-muted-foreground" data-testid="text-cat-preview-summary">
              {goodRows} ready{preview.length - goodRows ? `, ${preview.length - goodRows} with a problem` : ""}.
              {columns ? ` Using columns: "${columns.name}" for name, "${columns.email}" for email, "${columns.regNumber}" for reg no.` : " No column titles found, so each row was read by its contents; check the reg numbers below."}
            </p>
          )}
          {preview && (
            <div className="rounded-md border text-xs max-h-56 overflow-auto">
              <table className="w-full">
                <thead className="bg-muted/50 text-left"><tr><th className="p-2">Line</th><th className="p-2">Name</th><th className="p-2">Email</th><th className="p-2">Reg no.</th><th className="p-2" /></tr></thead>
                <tbody>
                  {preview.map((r) => (
                    <tr key={r.line} className={r.error ? "bg-destructive/5" : ""}>
                      <td className="p-2 text-muted-foreground">{r.line}</td><td className="p-2">{r.name}</td><td className="p-2">{r.email}</td>
                      <td className="p-2 font-mono">{r.regNumber}</td><td className="p-2 text-destructive">{r.error}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm"><Switch checked={sendNow} onCheckedChange={setSendNow} />Email their links now</label>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" size="sm" disabled={!text.trim() || check.isPending} onClick={() => check.mutate(undefined)}>Check rows</Button>
              <Button size="sm" disabled={!preview || !goodRows || add.isPending} onClick={() => add.mutate()} data-testid="button-add-cat-students">
                {add.isPending ? "Adding…" : preview ? `Add ${goodRows} student${goodRows === 1 ? "" : "s"}` : "Add"}
              </Button>
            </div>
          </div>
          {preview && preview.some((r) => r.error) && <p className="text-xs text-muted-foreground">Rows with a problem are skipped. Fix them and add them again.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-3 space-y-0">
          <div className="mr-auto">
            <CardTitle className="text-base">Students with a link</CardTitle>
            <CardDescription>{counts.total} with a link · {counts.submitted} submitted</CardDescription>
          </div>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, reg no." className="h-8 w-56" />
          <Button size="sm" disabled={!unsent || send.isPending} onClick={() => send.mutate(undefined)} data-testid="button-send-unsent">
            <Send className="w-3.5 h-3.5 mr-1" />Send to {unsent} not yet emailed
          </Button>
          <Button
            size="sm" variant="outline" disabled={!released || !resultsWaiting || emailResults.isPending} onClick={() => emailResults.mutate(undefined)}
            title={released ? "Emails each submitted student their link; it now opens their results" : "Release the results in the Results tab first"} data-testid="button-email-results"
          >
            <Trophy className="w-3.5 h-3.5 mr-1" />Email results to {resultsWaiting}
          </Button>
        </CardHeader>
        {!released && counts.submitted > 0 && (
          <p className="px-6 pb-3 text-xs text-muted-foreground">Results aren't released yet. Release them in the Results tab, then email the results links.</p>
        )}
        {picked.length > 0 && (
          <div className="mx-6 mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="cat-links-bulk-bar">
            <span className="mr-auto font-medium">{picked.length} selected</span>
            <Button size="sm" variant="outline" disabled={send.isPending} onClick={() => send.mutate(picked.filter((l) => !l.revokedAt).map((l) => l.id))}><Mail className="w-3.5 h-3.5 mr-1" />Email CAT link</Button>
            <Button size="sm" variant="outline" disabled={!released || emailResults.isPending} onClick={() => emailResults.mutate(picked.map((l) => l.id))}><Trophy className="w-3.5 h-3.5 mr-1" />Email results</Button>
            <Button size="sm" variant="destructive" onClick={() => setConfirmClear(true)} data-testid="button-clear-selected"><Trash2 className="w-3.5 h-3.5 mr-1" />Clear from this CAT</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Cancel</Button>
          </div>
        )}
        <CardContent className="p-0">
          {isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading…</p> : !links.length ? (
            <p className="p-6 text-sm text-muted-foreground">No students yet. Paste the paid students above.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr><th className="p-3 w-8"><Checkbox checked={allPicked} onCheckedChange={toggleAll} aria-label="Select all" /></th><th className="p-3">Student</th><th className="p-3">Reg no.</th><th className="p-3">Status</th><th className="p-3">Link emailed</th><th className="p-3">Results emailed</th><th className="p-3 text-right">Actions</th></tr>
                </thead>
                <tbody>
                  {visible.map((l) => (
                    <tr key={l.id} className={`border-t ${l.revokedAt ? "opacity-60" : ""}`} data-testid={`row-cat-link-${l.id}`}>
                      <td className="p-3"><Checkbox checked={selected.has(l.id)} onCheckedChange={() => toggle(l.id)} aria-label={`Select ${l.name}`} /></td>
                      <td className="p-3"><div className="font-medium">{l.name}</div><div className="text-xs text-muted-foreground">{l.email}</div></td>
                      <td className="p-3 font-mono text-xs">
                        {editing?.id === l.id ? (
                          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); update.mutate({ id: l.id, regNumber: editing.value }); }}>
                            <Input value={editing.value} onChange={(e) => setEditing({ id: l.id, value: e.target.value })} className="h-7 w-36 font-mono text-xs" autoFocus />
                            <Button size="sm" className="h-7" type="submit">Save</Button>
                          </form>
                        ) : (
                          <button className="hover:underline" title="Edit reg no." onClick={() => setEditing({ id: l.id, value: l.regNumber ?? "" })}>{l.regNumber || "—"}</button>
                        )}
                      </td>
                      <td className="p-3">{statusBadge(l)}</td>
                      <td className="p-3 text-xs text-muted-foreground">{l.sentAt ? formatNairobi(l.sentAt) : "—"}</td>
                      <td className="p-3 text-xs text-muted-foreground">{l.resultsSentAt ? formatNairobi(l.resultsSentAt) : "—"}</td>
                      <td className="p-3">
                        <div className="flex justify-end gap-1">
                          {l.revokedAt ? (
                            <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: l.id, revoked: false })}><RotateCcw className="w-3.5 h-3.5 mr-1" />Switch on</Button>
                          ) : (
                            <>
                              {l.lockedUntil && new Date(l.lockedUntil) > new Date() && (
                                <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: l.id, unlock: true })}>Unlock</Button>
                              )}
                              <Button size="sm" variant="ghost" title="Copy link (e.g. for WhatsApp)" onClick={() => copy(l)}><Copy className="w-3.5 h-3.5" /></Button>
                              <Button size="sm" variant="ghost" title={l.sentAt ? "Email again" : "Email link"} onClick={() => send.mutate([l.id])}><Mail className="w-3.5 h-3.5" /></Button>
                              <Button size="sm" variant="ghost" title="Switch off this link" onClick={() => update.mutate({ id: l.id, revoked: true })}><Ban className="w-3.5 h-3.5" /></Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear {picked.length} student{picked.length === 1 ? "" : "s"} from this CAT?</AlertDialogTitle>
            <AlertDialogDescription>
              Their links stop working and their attempts, answers and marks for this CAT are deleted for good
              ({picked.filter((l) => l.attemptStatus === "submitted").length} of them have submitted). This can't be undone.
              Students with a portal account, class or other CATs keep everything else.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90" disabled={clear.isPending}
              onClick={(e) => { e.preventDefault(); clear.mutate(picked.map((l) => l.id)); }} data-testid="button-confirm-clear"
            >
              {clear.isPending ? "Clearing…" : "Delete their answers"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

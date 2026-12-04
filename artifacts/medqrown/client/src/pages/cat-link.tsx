import { useEffect, useState } from "react";
import { useLocation, useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, IdCard, Link2Off } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorBody, apiErrorMessage } from "@/lib/api-error";
import { formatNairobi } from "@/lib/datetime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { MedQrownBrand } from "@/components/MedQrownBrand";

type LinkView = { examTitle: string; opensAt: string | null; closesAt: string | null; state: "open" | "not_open" | "closed" | "submitted" | "revoked" | "unavailable" };

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.message || "Something went wrong. Please try again.");
  return body as T;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gradient-to-b from-background to-primary/5 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><MedQrownBrand /></div>
        <Card className="border-border/50 shadow-sm"><CardContent className="p-6 space-y-4">{children}</CardContent></Card>
      </div>
    </div>
  );
}

function Message({ icon: Icon, title, children, tone = "muted" }: { icon: typeof Clock; title: string; children?: React.ReactNode; tone?: "muted" | "good" | "bad" }) {
  const color = tone === "good" ? "text-green-600 bg-green-500/10" : tone === "bad" ? "text-destructive bg-destructive/10" : "text-primary bg-primary/10";
  return (
    <div className="text-center space-y-2">
      <div className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto ${color}`}><Icon className="w-6 h-6" /></div>
      <h1 className="text-xl font-bold">{title}</h1>
      {children && <div className="text-sm text-muted-foreground space-y-1">{children}</div>}
    </div>
  );
}

/** /cat/:token — the pay-per-CAT link from the student's email. */
export function CatLinkPage() {
  const { token } = useParams<{ token: string }>();
  const [, setLocation] = useLocation();
  const [regNumber, setRegNumber] = useState("");
  const [error, setError] = useState("");
  const { data, isLoading, error: loadError, refetch } = useQuery<LinkView>({
    queryKey: ["cat-link", token],
    queryFn: () => getJson<LinkView>(`/api/cat-link/${encodeURIComponent(token)}`),
    retry: false,
  });

  // Waiting for the CAT to open: check again every 30 seconds so the form appears on its own.
  useEffect(() => {
    if (data?.state !== "not_open") return;
    const timer = setInterval(() => refetch(), 30000);
    return () => clearInterval(timer);
  }, [data?.state, refetch]);

  const verify = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/cat-link/${encodeURIComponent(token)}/verify`, { regNumber })).json(),
    onSuccess: (result: { examId: number; attemptStatus: string }) =>
      setLocation(result.attemptStatus === "submitted" ? `/student/exam-review?examId=${result.examId}` : "/student/instructions"),
    onError: (e) => {
      setError(apiErrorMessage(e));
      if (apiErrorBody(e)?.state) refetch();
    },
  });

  if (isLoading) return <Shell><p className="text-center text-sm text-muted-foreground">Loading your CAT…</p></Shell>;
  if (loadError || !data) {
    return (
      <Shell>
        <Message icon={Link2Off} title="Link not recognised" tone="bad">
          <p>{(loadError as Error)?.message || "Check you opened the full link from your email."}</p>
        </Message>
      </Shell>
    );
  }

  const schedule = (
    <p className="text-xs text-muted-foreground text-center">
      Opens {formatNairobi(data.opensAt)} · Closes {formatNairobi(data.closesAt)}
    </p>
  );

  const submitted = data.state === "submitted";
  if (data.state === "not_open") {
    return (
      <Shell>
        <Message icon={Clock} title={data.examTitle}>
          <p>This CAT opens <b>{formatNairobi(data.opensAt)}</b>.</p>
          <p>Keep this page open, or come back to the same link then.</p>
        </Message>
      </Shell>
    );
  }
  if (data.state !== "open" && !submitted) {
    const text = data.state === "closed" ? `${data.examTitle} has closed.`
      : data.state === "revoked" ? "This link has been switched off. Contact us if you think that's a mistake."
      : `${data.examTitle} isn't available right now.`;
    return <Shell><Message icon={Link2Off} title="Link not active" tone="bad"><p>{text}</p></Message>{data.state === "closed" && schedule}</Shell>;
  }

  return (
    <Shell>
      <div className="text-center space-y-1">
        <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto"><IdCard className="w-6 h-6" /></div>
        <h1 className="text-xl font-bold">{data.examTitle}</h1>
        <p className="text-sm text-muted-foreground">
          {submitted ? "You've submitted this CAT. Enter your registration number to see your results." : "Enter your registration number to start."}
        </p>
      </div>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setError(""); verify.mutate(); }}>
        <div className="space-y-1.5">
          <Label htmlFor="reg-number">Registration number</Label>
          <Input
            id="reg-number" value={regNumber} autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false}
            placeholder="e.g. H31/12345/2023" onChange={(e) => setRegNumber(e.target.value)} data-testid="input-reg-number"
          />
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <Button type="submit" className="w-full" disabled={!regNumber.trim() || verify.isPending} data-testid="button-start-cat">
          {verify.isPending ? "Checking…" : submitted ? "See my results" : "Continue"}
        </Button>
      </form>
      {!submitted && schedule}
    </Shell>
  );
}

/** /cat/done — where a CAT-link student lands when they finish or their session has ended. */
export function CatLinkDonePage() {
  const [, setLocation] = useLocation();
  const { data, error } = useQuery<{ examId: number; examTitle: string; attemptStatus: string; name: string }>({
    queryKey: ["/api/cat-link-session"],
    queryFn: () => getJson("/api/cat-link-session"),
    retry: false,
  });
  if (error) {
    return (
      <Shell>
        <Message icon={CheckCircle2} title="All done" tone="good">
          <p>You can close this page.</p>
          <p>To see your results again, open the link from your email and enter your registration number.</p>
        </Message>
      </Shell>
    );
  }
  if (!data) return <Shell><p className="text-center text-sm text-muted-foreground">Loading…</p></Shell>;
  if (data.attemptStatus !== "submitted") {
    return <Shell><Message icon={Clock} title={data.examTitle}><p>Your CAT isn't submitted yet. Open your CAT link from your email again to carry on.</p></Message></Shell>;
  }
  return (
    <Shell>
      <Message icon={CheckCircle2} title="Submitted" tone="good">
        <p>Thanks{data.name ? `, ${data.name.split(" ")[0]}` : ""}. Your answers for <b>{data.examTitle}</b> are in.</p>
      </Message>
      <Button className="w-full" onClick={() => setLocation(`/student/exam-review?examId=${data.examId}`)}>See my results</Button>
    </Shell>
  );
}

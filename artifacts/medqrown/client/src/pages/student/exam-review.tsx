import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { queryClient } from "@/lib/queryClient";
import {
  Trophy, CheckCircle, XCircle, Clock, LogOut, MessageSquare,
  Star, Award, ImageIcon, TrendingUp, TrendingDown, Printer, Loader2, ArrowLeft
} from "lucide-react";
import { MedQrownBrand } from "@/components/MedQrownBrand";
import { ImageDescriptionInfo } from "@/components/student/image-description-info";

export default function StudentResults() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [feedbackText, setFeedbackText] = useState("");
  const [feedbackRating, setFeedbackRating] = useState(0);

  const searchParams = new URLSearchParams(window.location.search);
  const examId = searchParams.get("examId");
  const [attemptId, setAttemptId] = useState<string | null>(searchParams.get("attemptId"));
  const resultsUrl = examId
    ? `/api/student/exams/${examId}/results${attemptId ? `?attemptId=${encodeURIComponent(attemptId)}` : ""}`
    : "/api/student/results";

  const selectAttempt = (id: number) => {
    const params = new URLSearchParams(window.location.search);
    params.set("attemptId", String(id));
    window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
    setAttemptId(String(id));
  };

  // The session is needed for every view (with or without ?examId=) to know who is signed in.
  const { data: session, isLoading: sessionLoading } = useQuery<any>({
    queryKey: ["/api/student/session"],
  });

  const { data: results, isLoading } = useQuery<any>({
    queryKey: [resultsUrl],
    refetchInterval: (query) => {
      const data = query.state.data as any;
      if (data?.markingInProgress) return 3000;
      return false;
    },
  });

  const submitFeedback = useMutation({
    mutationFn: async () => {
      if (examId) {
        // Feedback for specific exam (optional depending on API, but let's send it to original endpoint)
        await apiRequest("POST", "/api/student/feedback", { content: feedbackText, rating: feedbackRating, examId: parseInt(examId) });
      } else {
        await apiRequest("POST", "/api/student/feedback", { content: feedbackText, rating: feedbackRating });
      }
    },
    onSuccess: () => {
      toast({ title: "Feedback submitted, thank you!" });
      setFeedbackText("");
      setFeedbackRating(0);
    },
  });

  // Pay-per-CAT link sessions see this one page only: no dashboard or portal to go back to.
  const viaLink = !!session?.viaLink;
  const handleLogout = async () => {
    await apiRequest("POST", "/api/student/logout");
    setLocation(viaLink ? "/cat/done" : "/portal");
  };

  const handlePrint = () => {
    window.print();
  };

  if (isLoading || sessionLoading) {
    return (
      <div className="min-h-screen bg-background p-6">
        <div className="max-w-3xl mx-auto space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-60 rounded-xl" />
        </div>
      </div>
    );
  }

  if (!session) {
    setLocation("/portal");
    return null;
  }

  const attemptSwitcher = results?.attempts?.length > 1 && (
    <div className="flex flex-wrap gap-2 print:hidden" role="tablist" aria-label="Attempts" data-testid="attempt-switcher">
      {results.attempts.map((a: any) => {
        const selected = a.attemptId === results.attemptId;
        return (
          <Button
            key={a.attemptId}
            size="sm"
            variant={selected ? "default" : "outline"}
            role="tab"
            aria-selected={selected}
            onClick={() => selectAttempt(a.attemptId)}
            data-testid={`button-attempt-${a.attemptNumber}`}
          >
            Attempt {a.attemptNumber}
            <span className={`ml-1.5 text-xs ${selected ? "opacity-90" : "text-muted-foreground"}`}>
              {a.markingInProgress ? "marking" : `${Math.round(a.percentage)}%`}
            </span>
          </Button>
        );
      })}
    </div>
  );

  if (results?.markingInProgress) {
    const progressPercent = results.totalSAQ > 0
      ? (results.markedSAQ / results.totalSAQ) * 100
      : 0;

    return (
      <div className="min-h-screen bg-gradient-to-b from-background to-primary/3">
        <header className="border-b bg-card/80 backdrop-blur-sm">
          <div className="max-w-3xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div>
                <MedQrownBrand size="sm" />
                <p className="text-xs text-muted-foreground">Welcome, {session?.studentName}</p>
              </div>
            </div>
            {!viaLink && (
              <Button variant="outline" size="sm" onClick={() => setLocation("/student/dashboard")} className="gap-1.5">
                <ArrowLeft className="w-3.5 h-3.5" />Back to dashboard
              </Button>
            )}
          </div>
        </header>

        <main className="max-w-3xl mx-auto px-4 py-6 space-y-4">
          {attemptSwitcher}
          <Card className="border-primary/10 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-primary/5 to-transparent p-1" />
            <CardContent className="py-14 text-center space-y-6">
              <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-primary/10 border border-primary/20 mb-2">
                <Loader2 className="w-10 h-10 text-primary animate-spin" />
              </div>
              <div>
                <h2 className="text-xl font-bold mb-2" data-testid="text-marking-title">AI Marking in Progress</h2>
                <p className="text-muted-foreground max-w-sm mx-auto" data-testid="text-marking-message">
                  Your answers are being evaluated. This may take 5–10 minutes. You can leave this page and return at any time to view your results.
                </p>
              </div>
              <div className="max-w-xs mx-auto space-y-2">
                <Progress value={progressPercent} className="h-2" />
                <p className="text-sm text-muted-foreground" data-testid="text-marking-progress">
                  {results.markedSAQ} of {results.totalSAQ} answers marked
                </p>
              </div>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  const percentage = Number(results?.percentage ?? 0);
  // Encouraging, not pass/fail: the score speaks for itself.
  const band = percentage >= 75
    ? { title: "Excellent work", note: "You've got a strong grip on this material." }
    : percentage >= 50
      ? { title: "Solid effort", note: "Review the questions you missed to lock them in." }
      : { title: "Every attempt counts", note: viaLink ? "Go through the answers below to see where the marks went." : "Go through the answers below — we'll cover the tricky ones at Saturday revision." };

  return (
    <div className="min-h-screen bg-gradient-to-b from-background to-primary/3">
      <header className="border-b bg-card/80 backdrop-blur-sm print:hidden">
        <div className="max-w-3xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div>
              <MedQrownBrand size="sm" />
              <p className="text-xs text-muted-foreground">Welcome, {session?.studentName}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!viaLink && (
              <Button variant="outline" size="sm" onClick={() => setLocation("/student/dashboard")} className="gap-1.5" data-testid="button-back-dashboard">
                <ArrowLeft className="w-3.5 h-3.5" />Back
              </Button>
            )}
            {results?.released && (
              <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1.5" data-testid="button-print">
                <Printer className="w-3.5 h-3.5" />
                Print
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={handleLogout} className="gap-1.5" data-testid="button-logout">
              <LogOut className="w-3.5 h-3.5" />
              {viaLink ? "Done" : "Logout"}
            </Button>
          </div>
        </div>
      </header>

      <div className="hidden print:block print:mb-6 print:border-b print:pb-4">
        <div className="max-w-3xl mx-auto px-4 flex items-center gap-3">
          <div>
            <MedQrownBrand size="sm" />
            <p className="text-sm text-muted-foreground">Student: {session?.studentName}</p>
          </div>
        </div>
      </div>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
        {!results?.released ? (
          <Card className="border-primary/10 shadow-sm overflow-hidden">
            <div className="h-1.5 bg-gradient-to-r from-primary to-emerald-400" />
            <CardContent className="py-12 text-center space-y-4">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-green-500/10 border border-green-500/20">
                <CheckCircle className="w-8 h-8 text-green-600" />
              </div>
              <div>
                <h2 className="text-xl font-bold">Exam submitted</h2>
                <p className="text-muted-foreground max-w-sm mx-auto mt-1" data-testid="text-waiting-message">
                  {viaLink
                    ? "Your answers are saved. Your results will show here once they're released: open the same link from your email and enter your registration number again."
                    : "Your answers are saved. Results appear here once your tutors release them — we'll notify you."}
                </p>
              </div>
              {!viaLink && (
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  <Button onClick={() => setLocation("/student/dashboard")}>Back to dashboard</Button>
                  <Button variant="outline" onClick={() => setLocation("/student/results")}>My results</Button>
                </div>
              )}
            </CardContent>
          </Card>
        ) : (
          <>
            {attemptSwitcher}
            <Card className="border-primary/10 shadow-sm overflow-hidden">
              <div className="h-1.5 bg-gradient-to-r from-primary to-emerald-400" />
              <CardContent className="pt-6 pb-5">
                <div className="text-center mb-6">
                  <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-3 bg-primary/10 border border-primary/20">
                    <TrendingUp className="w-8 h-8 text-primary" />
                  </div>
                  <h2 className="text-xl font-bold" data-testid="text-exam-title">{results.examTitle}</h2>
                  {results.attempts?.length > 1 && (
                    <p className="text-sm text-muted-foreground mt-1" data-testid="text-attempt-number">
                      Attempt {results.attemptNumber} of {results.attempts.length}
                    </p>
                  )}
                  <p className="text-base font-semibold text-primary mt-2">{band.title}</p>
                  <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">{band.note}</p>
                </div>

                <div className="grid grid-cols-3 gap-3 sm:gap-4">
                  <div className="text-center p-3 rounded-xl bg-primary/5 border border-primary/10">
                    <p className="text-2xl sm:text-3xl font-bold text-primary" data-testid="text-score">{results.totalScore}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Score</p>
                  </div>
                  <div className="text-center p-3 rounded-xl bg-muted/50 border">
                    <p className="text-2xl sm:text-3xl font-bold" data-testid="text-max-score">{results.maxScore}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Out of</p>
                  </div>
                  <div className="text-center p-3 rounded-xl bg-primary/5 border border-primary/10">
                    <p className="text-2xl sm:text-3xl font-bold text-primary" data-testid="text-percentage">{percentage.toFixed(0)}%</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Percentage</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <div className="space-y-3">
              <h3 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider px-1">Question Breakdown</h3>
              {results.questions?.map((q: any, idx: number) => (
                <Card key={q.id} className="shadow-sm overflow-hidden" data-testid={`card-result-${q.id}`}>
                  <div className="bg-gradient-to-r from-primary/5 to-transparent px-4 py-2 border-b border-primary/5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-xs font-bold text-primary">
                        {idx + 1}
                      </span>
                      <Badge variant="outline" className="text-xs bg-background">{q.type.toUpperCase()}</Badge>
                      <span className="text-xs text-muted-foreground">{q.marks} mark{q.marks > 1 ? "s" : ""}</span>
                      {q.imageUrl && (
                        <Badge variant="outline" className="text-xs bg-background">
                          <ImageIcon className="w-3 h-3 mr-0.5" />Image
                        </Badge>
                      )}
                    </div>
                  </div>
                  <CardContent className="p-4 space-y-3">
                    <p className="text-sm font-medium leading-relaxed whitespace-pre-wrap">{q.content}</p>

                    {q.imageUrl && (
                      <div className="relative rounded-xl border bg-muted/30 p-3">
                        <img
                          src={q.imageUrl}
                          alt={q.imageCaption || "Question image"}
                          className="max-w-full max-h-56 rounded-lg mx-auto object-contain"
                          data-testid={`img-question-${q.id}`}
                        />
                        {q.imageCaption && <ImageDescriptionInfo description={q.imageCaption} />}
                      </div>
                    )}

                    {[...(q.responses?.length ? q.responses : [{ id: `none-${q.id}`, answer: null, isCorrect: false, marksAwarded: 0, subquestionId: null }])].sort((a: any, b: any) => {
                        const ai = q.subquestions?.findIndex((s: any) => s.id === a.subquestionId) ?? 0;
                        const bi = q.subquestions?.findIndex((s: any) => s.id === b.subquestionId) ?? 0;
                        return ai - bi;
                      }).map((r: any) => {
                      const subQ = q.subquestions?.find((s: any) => s.id === r.subquestionId);
                      return (
                        <div key={r.id} className="rounded-lg border bg-muted/20 p-3 space-y-2">
                          {subQ && (
                            <p className="text-xs font-medium text-primary/80 flex items-center gap-1">
                              <span className="w-4 h-4 rounded-full bg-primary/10 inline-flex items-center justify-center text-[10px] font-bold">
                                {String.fromCharCode(97 + (q.subquestions?.indexOf(subQ) || 0))}
                              </span>
                              {subQ.content}
                            </p>
                          )}
                          <div className="flex items-start gap-2">
                            <div className="mt-0.5 shrink-0">
                              {r.isCorrect === true ? (
                                <div className="w-5 h-5 rounded-full bg-green-500/10 flex items-center justify-center">
                                  <CheckCircle className="w-3.5 h-3.5 text-green-600" />
                                </div>
                              ) : r.isCorrect === false ? (
                                <div className="w-5 h-5 rounded-full bg-red-500/10 flex items-center justify-center">
                                  <XCircle className="w-3.5 h-3.5 text-destructive" />
                                </div>
                              ) : (
                                <div className="w-5 h-5 rounded-full bg-muted flex items-center justify-center">
                                  <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                                </div>
                              )}
                            </div>
                            {q.type === "mcq" && q.options ? (
                              <div className="flex-1 min-w-0 space-y-1.5">
                                {r.answer == null && (
                                  <p className="text-xs italic text-muted-foreground mb-1">No answer selected</p>
                                )}
                                {q.options.map((o: any, oi: number) => {
                                  const label = String.fromCharCode(65 + oi);
                                  const isStudentPick = String(o.id) === r.answer;
                                  const isCorrectOpt = o.isCorrect;
                                  const isWrongPick = isStudentPick && !isCorrectOpt;
                                  const isCorrectPick = isStudentPick && isCorrectOpt;
                                  return (
                                    <div key={o.id} className={`flex items-start gap-2 rounded-md px-2.5 py-1.5 border text-sm transition-colors
                                      ${isCorrectPick ? "bg-green-50 border-green-400 dark:bg-green-950/30 dark:border-green-600" :
                                        isWrongPick ? "bg-red-50 border-red-400 dark:bg-red-950/30 dark:border-red-600" :
                                        isCorrectOpt ? "bg-green-50/60 border-green-300 dark:bg-green-950/20 dark:border-green-700" :
                                        "bg-muted/30 border-transparent"}`}>
                                      <span className={`font-bold text-xs mt-0.5 shrink-0 w-4 ${isCorrectOpt ? "text-green-700 dark:text-green-400" : isWrongPick ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>{label}</span>
                                      <span className={`flex-1 leading-snug ${isCorrectOpt ? "font-medium" : ""}`}>{o.content}</span>
                                      <span className="shrink-0 flex items-center gap-1">
                                        {isCorrectPick && <><CheckCircle className="w-3.5 h-3.5 text-green-600" /><span className="text-xs text-green-600 font-medium">Your answer ✓</span></>}
                                        {isWrongPick && <><XCircle className="w-3.5 h-3.5 text-red-500" /><span className="text-xs text-red-500 font-medium">Your answer</span></>}
                                        {!isStudentPick && isCorrectOpt && <><CheckCircle className="w-3.5 h-3.5 text-green-600" /><span className="text-xs text-green-600 font-medium">Correct</span></>}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="flex-1 min-w-0">
                                <p className="text-sm">
                                  <span className="text-muted-foreground">Your answer: </span>
                                  {r.answer == null ? (
                                    <span className="italic text-muted-foreground">No answer given</span>
                                  ) : (
                                    <span className="font-medium">{r.answer}</span>
                                  )}
                                </p>
                                {(subQ?.expectedAnswer || q.expectedAnswer) && (
                                  <p className="text-sm mt-2 rounded-md bg-green-500/5 border border-green-500/20 px-2.5 py-1.5">
                                    <span className="text-xs font-semibold text-green-700 dark:text-green-400">Model answer: </span>
                                    <span className="whitespace-pre-wrap">{subQ?.expectedAnswer || q.expectedAnswer}</span>
                                  </p>
                                )}
                              </div>
                            )}
                            {r.marksAwarded != null && (
                              <Badge variant={r.marksAwarded > 0 ? "default" : "destructive"} className="text-xs shrink-0 self-start">
                                {r.marksAwarded}/{subQ?.marks || q.marks}
                              </Badge>
                            )}
                          </div>
                          {q.type === "mcq" && q.explanation && (
                            <div className="bg-primary/5 rounded-md px-3 py-2 border border-primary/15 flex gap-2">
                              <span className="text-xs font-semibold text-primary shrink-0 mt-0.5">Explanation:</span>
                              <p className="text-xs text-foreground/80 leading-relaxed">{q.explanation}</p>
                            </div>
                          )}
                          {r.aiFeedback && (
                            <div className="bg-background rounded-md px-3 py-2 border border-primary/10">
                              <p className="text-xs text-muted-foreground italic leading-relaxed">{r.aiFeedback}</p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        )}

        <Card className="border-primary/10 shadow-sm overflow-hidden print:hidden">
          <div className="bg-gradient-to-r from-primary/5 to-transparent p-1" />
          <CardHeader className="pb-3">
            <h3 className="font-semibold flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-primary" />
              Leave Feedback
            </h3>
            <p className="text-xs text-muted-foreground">Help us improve future exams</p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  onClick={() => setFeedbackRating(star)}
                  className="p-1 transition-transform hover:scale-110"
                  data-testid={`button-star-${star}`}
                >
                  <Star className={`w-6 h-6 transition-colors ${star <= feedbackRating ? "text-yellow-500 fill-yellow-500" : "text-muted-foreground/30"}`} />
                </button>
              ))}
              {feedbackRating > 0 && (
                <span className="text-xs text-muted-foreground ml-2">{feedbackRating}/5</span>
              )}
            </div>
            <Textarea
              value={feedbackText}
              onChange={(e) => setFeedbackText(e.target.value)}
              placeholder="Share your experience with this exam..."
              className="min-h-[80px] bg-background"
              data-testid="textarea-feedback"
            />
            <Button
              size="sm"
              onClick={() => submitFeedback.mutate()}
              disabled={!feedbackText || submitFeedback.isPending}
              data-testid="button-submit-feedback"
            >
              {submitFeedback.isPending ? "Submitting..." : "Submit Feedback"}
            </Button>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}

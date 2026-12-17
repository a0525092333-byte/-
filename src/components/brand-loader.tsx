import { BrandLogo } from "@/components/brand-logo";

type BrandLoaderProps = {
  /** טקסט קצר מתחת ללוגו */
  label?: string;
  /** האם לתפוס מסך מלא (פתיחת האפליקציה) או רק בתוך עמוד/כרטיס */
  fullScreen?: boolean;
  /** התאמת גובה/רוחב נוסף */
  className?: string;
};

export function BrandLoader({
  label = "טוען נתונים…",
  fullScreen = false,
  className = "",
}: BrandLoaderProps) {
  const content = (
    <div className="flex flex-col items-center justify-center gap-4 text-center">
      <div className="relative flex items-center justify-center">
        {/* הילה מוזהבת עדינה שפועמת מאחורי הלוגו */}
        <div
          aria-hidden="true"
          className="absolute inset-0 -m-3 rounded-full bg-amber-400/20 blur-xl animate-pulse"
        />
        {/* הלוגו עצמו עם תנועת נשימה חלקה */}
        <div className="relative animate-[nsmm-breathe_1.6s_ease-in-out_infinite]">
          <BrandLogo className="h-12 w-auto sm:h-14" darkText />
        </div>
      </div>

      {/* פס טעינה דק ונקי בצבעי המותג */}
      <div className="h-1 w-28 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-amber-300 via-amber-500 to-amber-300 animate-[nsmm-slide_1.2s_ease-in-out_infinite]" />
      </div>

      {label ? (
        <p className="text-sm font-bold text-muted-foreground">{label}</p>
      ) : null}
    </div>
  );

  if (fullScreen) {
    return (
      <div
        dir="rtl"
        className={`flex min-h-[100dvh] w-full items-center justify-center bg-background p-6 ${className}`}
      >
        {content}
      </div>
    );
  }

  return (
    <div
      dir="rtl"
      className={`flex w-full items-center justify-center py-14 ${className}`}
    >
      {content}
    </div>
  );
}

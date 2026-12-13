// Reserve space before the first result or validation error arrives.
// The sheet has one scroll owner until both panes fit side by side.
export const managementDialog = "h-[90dvh] max-h-[90dvh] gap-0 wrap-anywhere sm:h-[min(48rem,90dvh)] sm:max-h-[90dvh] sm:w-[calc(100vw-3rem)] sm:max-w-6xl"
export const managementBody = "grid min-h-0 flex-1 content-start grid-cols-1 overflow-y-auto overscroll-contain scroll-py-3 lg:grid-cols-2 lg:grid-rows-1 lg:content-stretch"
export const managementPane = "min-w-0 space-y-5 p-4 sm:p-6 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:scroll-py-3"

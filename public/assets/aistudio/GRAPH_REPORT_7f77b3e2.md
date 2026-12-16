# Graph Report - cohort-004-project  (2026-12-16)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 783 nodes · 2529 edges · 27 communities (25 shown, 2 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `b214b5c3`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Community 0
- Community 1
- Community 2
- Community 3
- Community 4
- Community 5
- Community 6
- Community 7
- Community 8
- Community 9
- Community 10
- Community 11
- Community 12
- Community 13
- Community 14
- Community 15
- Community 16
- Community 17
- Community 18
- Community 19
- Community 20
- Community 21
- Community 22
- Community 23
- Community 24
- Community 25
- Community 26

## God Nodes (most connected - your core abstractions)
1. `Button()` - 75 edges
2. `getCurrentUserId()` - 63 edges
3. `Card()` - 62 edges
4. `CardContent()` - 62 edges
5. `cn()` - 42 edges
6. `getUserById()` - 37 edges
7. `CardHeader()` - 35 edges
8. `react-router` - 35 edges
9. `parseFormData()` - 30 edges
10. `InstructorCourseEditor()` - 28 edges

## Surprising Connections (you probably didn't know these)
- `ErrorBoundary()` --calls--> `Button()`  [EXTRACTED]
  app/routes/instructor.$courseId.lessons.$lessonId.quiz.tsx → app/components/ui/button.tsx
- `ErrorBoundary()` --calls--> `Button()`  [EXTRACTED]
  app/routes/instructor.$courseId.students.tsx → app/components/ui/button.tsx
- `ErrorBoundary()` --calls--> `Button()`  [EXTRACTED]
  app/routes/team.tsx → app/components/ui/button.tsx
- `SelectLabel()` --calls--> `cn()`  [EXTRACTED]
  app/components/ui/select.tsx → app/lib/utils.ts
- `SelectSeparator()` --calls--> `cn()`  [EXTRACTED]
  app/components/ui/select.tsx → app/lib/utils.ts

## Import Cycles
- None detected.

## Communities (27 total, 2 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.07
Nodes (73): CourseImage(), Button(), buttonVariants, Card(), CardAction(), CardContent(), CardDescription(), CardFooter() (+65 more)

### Community 1 - "Community 1"
Cohesion: 0.06
Nodes (63): extractVideoId(), loadYouTubeAPI(), Window, YouTubePlayer(), YouTubePlayerProps, resolveCountry(), mockFetch, mockSession (+55 more)

### Community 2 - "Community 2"
Cohesion: 0.07
Nodes (38): MonacoMarkdownEditor(), MonacoMarkdownEditorProps, Input(), Label(), Select(), SelectContent(), SelectItem(), SelectLabel() (+30 more)

### Community 3 - "Community 3"
Cohesion: 0.07
Nodes (53): action(), AddLessonForm(), handleKeyDown(), handleSubmit(), AddModuleForm(), handleKeyDown(), handleSubmit(), courseEditorActionSchema (+45 more)

### Community 4 - "Community 4"
Cohesion: 0.06
Nodes (40): QuestionType, MultipleChoice, TrueFalse, action(), ErrorBoundary(), generateId(), quizActionSchema, QuizBuilderWizard() (+32 more)

### Community 5 - "Community 5"
Cohesion: 0.07
Nodes (29): destroySession(), sessionStorage, setCurrentUserId(), setDevCountry(), ParseFailure, parseFormData(), parseJsonBody(), ParseResult (+21 more)

### Community 6 - "Community 6"
Cohesion: 0.08
Nodes (38): DevUI(), DevUIProps, DevUser, RoleBadge(), roleBadgeColors, CurrentUser, isVisible(), NavItem (+30 more)

### Community 7 - "Community 7"
Cohesion: 0.14
Nodes (21): action(), adminCategoryActionSchema, CategoryRow(), handleCancel(), handleKeyDown(), handleSave(), CreateCategoryRow(), handleCancel() (+13 more)

### Community 8 - "Community 8"
Cohesion: 0.08
Nodes (24): dependencies, clsx@^2.1.1, drizzle-orm@^0.44.2, @hello-pangea/dnd@^18.0.1, isbot@^5.1.31, lucide-react@^0.563.0, monaco-editor@^0.55.1, radix-ui@^1.4.3 (+16 more)

### Community 9 - "Community 9"
Cohesion: 0.13
Nodes (16): TeamMemberRole, Admin, Member, teamMembers, teams, CopyButton(), CouponRow, CourseStats (+8 more)

### Community 10 - "Community 10"
Cohesion: 0.09
Nodes (23): devDependencies, ai-hero-cli@^0.4.1, prettier@^3.8.1, shadcn@^3.8.4, tailwindcss@^4.1.13, tsx@^4.19.4, @types/better-sqlite3@^7.6.13, @types/node@^22 (+15 more)

### Community 11 - "Community 11"
Cohesion: 0.11
Nodes (18): CourseStatus, Archived, Draft, Published, LessonProgressStatus, Completed, InProgress, NotStarted (+10 more)

### Community 12 - "Community 12"
Cohesion: 0.10
Nodes (19): aliases, components, hooks, lib, ui, utils, iconLibrary, registries (+11 more)

### Community 13 - "Community 13"
Cohesion: 0.11
Nodes (17): compilerOptions, baseUrl, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+9 more)

### Community 14 - "Community 14"
Cohesion: 0.21
Nodes (12): coupons, enrollments, purchases, generateCode(), generateCoupons(), RedeemResult, createPurchase(), createTeamPurchase() (+4 more)

### Community 15 - "Community 15"
Cohesion: 0.19
Nodes (11): quizAnswers, quizAttempts, quizOptions, quizQuestions, quizzes, calculateGrade(), computeResult(), getScore() (+3 more)

### Community 16 - "Community 16"
Cohesion: 0.12
Nodes (15): class-variance-authority@^0.7.1, marked@^17.0.1, @react-router/node@7.12.0, @tailwindcss/typography@^0.5.19, description, tw-animate-css@^1.4.0, name, packageManager (+7 more)

### Community 17 - "Community 17"
Cohesion: 0.24
Nodes (12): categories, users, buildCourseQuery(), createCourse(), deleteCourse(), getAllCourses(), getCoursesByCategory(), getCoursesByInstructor() (+4 more)

### Community 18 - "Community 18"
Cohesion: 0.15
Nodes (9): createTestDb(), __dirname, __filename, migrationsFolder, seedBaseData(), better-sqlite3@^12.8.0, vitest@^3.2.3, better-sqlite3 (+1 more)

### Community 19 - "Community 19"
Cohesion: 0.26
Nodes (11): courses, lessonProgress, enrollUser(), findEnrollment(), getCourseEnrolledStudents(), getEnrollmentById(), getEnrollmentsByCourse(), getEnrollmentsByUser() (+3 more)

### Community 20 - "Community 20"
Cohesion: 0.14
Nodes (14): scripts, build, cherry-pick, db:generate, db:migrate, db:seed, dev, loc (+6 more)

### Community 21 - "Community 21"
Cohesion: 0.21
Nodes (8): lessons, videoWatchEvents, calculateWatchProgress(), getLastWatchPosition(), getMaxWatchPosition(), getWatchEventCount(), hasUserCompletedVideo(), hasUserWatchedVideo()

### Community 22 - "Community 22"
Cohesion: 0.17
Nodes (8): @react-router/dev@7.12.0, @tailwindcss/vite@^4.1.13, vite@^7.1.7, vite-tsconfig-paths@^5.1.4, @react-router/dev, @tailwindcss/vite, vite, vite-tsconfig-paths

### Community 23 - "Community 23"
Cohesion: 0.24
Nodes (7): db, sqlite, modules, ErrorBoundary(), InstructorStudentRoster(), progressBar(), quizScoreBadge()

### Community 24 - "Community 24"
Cohesion: 0.33
Nodes (3): @ai-hero/sandcastle@^0.12.0, @ai-hero/sandcastle, [prd, plan]

## Knowledge Gaps
- **13 isolated node(s):** `Archived`, `Draft`, `Published`, `Completed`, `InProgress` (+8 more)
  These have ≤1 connection - possible missing edges. (Counts symbols only; 237 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **2 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `react-router` connect `Community 5` to `Community 0`, `Community 1`, `Community 2`, `Community 3`, `Community 4`, `Community 6`, `Community 7`, `Community 8`, `Community 9`, `Community 16`, `Community 23`?**
  _High betweenness centrality (0.068) - this node is a cross-community bridge._
- **What connects `Archived`, `Draft`, `Published` to the rest of the system?**
  _13 weakly-connected nodes found - possible missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.0656183265385362 - nodes in this community are weakly interconnected._
- **Why does `Button()` connect `Community 0` to `Community 1`, `Community 2`, `Community 3`, `Community 4`, `Community 5`, `Community 6`, `Community 7`, `Community 9`, `Community 23`?**
  _High betweenness centrality (0.067) - this node is a cross-community bridge._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.06358024691358025 - nodes in this community are weakly interconnected._
- **Why does `drizzle-orm` connect `Community 14` to `Community 1`, `Community 3`, `Community 4`, `Community 6`, `Community 7`, `Community 8`, `Community 9`, `Community 11`, `Community 15`, `Community 16`, `Community 17`, `Community 18`, `Community 19`, `Community 21`, `Community 23`?**
  _High betweenness centrality (0.041) - this node is a cross-community bridge._
- **Should `Community 2` be split into smaller, more focused modules?**
  _Cohesion score 0.07191316146540028 - nodes in this community are weakly interconnected._
;;; agentic-work.el --- Getting Things Done outline over the agentic-work service  -*- lexical-binding: t; -*-

;; Version: 0.1.0
;; Package-Requires: ((emacs "29.1") (jsonrpc "1.0.16"))
;; Keywords: outlines, convenience

;;; Commentary:

;; An Emacs client for the agentic-work service, the same single writer the VS Code extension
;; and the `aw' CLI use.  The outline text comes from the service (one renderer for every
;; client), so this buffer shows exactly the lines VS Code shows; Emacs keeps the fold state
;; and sends every change to the service, which logs it with its author and keeps it undoable.
;;
;; Setup (the work root defaults to the one `aw' uses):
;;   (add-to-list 'load-path "<notepad>/plugins/agentic-work/emacs")
;;   (autoload 'agentic-work-outline "agentic-work" nil t)
;;   (global-set-key (kbd "C-c a") #'agentic-work-outline)
;;
;; Keys in the outline mirror VS Code: TAB / S-TAB fold, M-1..M-4 fold levels, RET open,
;; o open the first session, S-left / S-right state, S-up / S-down move, M-left / M-right
;; indent a subtask, C-c prefix menu (which-key shows it).  ? lists them all.

;;; Code:

(require 'jsonrpc)
(require 'subr-x)
(require 'cl-lib)

(defgroup agentic-work nil
  "Work items and agent sessions, org-style."
  :group 'tools)

(defun agentic-work--configured-root ()
  "The root install.sh recorded for `aw' in ~/.config/agentic-work/root, if any."
  (let ((f (expand-file-name "agentic-work/root" (or (getenv "XDG_CONFIG_HOME") "~/.config"))))
    (or (getenv "AGENTIC_WORK_ROOT")
        (and (file-readable-p f)
             (string-trim (with-temp-buffer (insert-file-contents f) (buffer-string)))))))

(defcustom agentic-work-root (agentic-work--configured-root)
  "The work folder: it holds inbox.md and missions/.
Defaults to the one `aw' uses ($AGENTIC_WORK_ROOT or ~/.config/agentic-work/root)."
  :type '(choice (const nil) directory))

(defcustom agentic-work-node
  (or (executable-find "node")
      (cl-find-if #'file-executable-p '("/opt/homebrew/bin/node" "/usr/local/bin/node"))
      "node")
  "Node.js used to run the service bridge."
  :type 'string)

(defcustom agentic-work-jira-url nil
  "Base URL for bare Jira keys, e.g. https://example.atlassian.net/browse/."
  :type '(choice (const nil) string))

(defconst agentic-work--plugin-dir
  (file-name-directory (directory-file-name (file-name-directory (or load-file-name buffer-file-name))))
  "The agentic-work plugin folder (parent of emacs/).")

(defconst agentic-work--buffer "*Getting Things Done*")

;; ------------------------------------------------------------------ faces

(defface agentic-work-header '((t :inherit bold)) "Outline title.")
(defface agentic-work-section '((t :inherit (bold shadow))) "Section lines (NEEDS YOU, DONE / WONT…).")
(defface agentic-work-blocked '((t :inherit (error bold))) "BLOCKED keyword.")
(defface agentic-work-following '((t :inherit warning)) "FOLLOWING keyword.")
(defface agentic-work-inprogress '((t :inherit link :underline nil)) "INPROGRESS keyword.")
(defface agentic-work-muted '((t :inherit shadow)) "INBOX, LATER and SOME_DAY keywords.")
(defface agentic-work-closed '((t :inherit shadow :strike-through nil)) "DONE and WONT keywords.")
(defface agentic-work-dim '((t :inherit shadow)) "Dimmed rows (done, following…).")
(defface agentic-work-why '((t :inherit (shadow italic))) "blocked by / waiting on lines.")
(defface agentic-work-attention '((t :inherit (warning bold))) "approve / answer.")
(defface agentic-work-unread '((t :inherit link :underline nil)) "The unread dot.")
(defface agentic-work-links '((t :inherit link)) "The ↗ N link marker.")

(defconst agentic-work--keyword-faces
  '(("BLOCKED" . agentic-work-blocked) ("FOLLOWING" . agentic-work-following)
    ("INPROGRESS" . agentic-work-inprogress) ("INBOX" . agentic-work-muted)
    ("LATER" . agentic-work-muted) ("SOME_DAY" . agentic-work-muted)
    ("DONE" . agentic-work-closed) ("WONT" . agentic-work-closed)))

;; ------------------------------------------------------------------ state

(defconst agentic-work--states '("INBOX" "INPROGRESS" "FOLLOWING" "BLOCKED" "LATER" "SOME_DAY" "DONE" "WONT"))
(defconst agentic-work--attention-order '("BLOCKED" "FOLLOWING" "INPROGRESS" "INBOX" "LATER" "SOME_DAY" "DONE" "WONT"))
(defconst agentic-work--cycle '("INBOX" "INPROGRESS" "FOLLOWING" "BLOCKED" "DONE"))
(defconst agentic-work--sub-cycle '(nil "INPROGRESS" "FOLLOWING" "BLOCKED" "DONE"))
(defconst agentic-work--reason-states '("BLOCKED" "FOLLOWING" "WONT"))
(defconst agentic-work--state-keys
  '((?i . "INBOX") (?p . "INPROGRESS") (?f . "FOLLOWING") (?b . "BLOCKED")
    (?l . "LATER") (?s . "SOME_DAY") (?d . "DONE") (?w . "WONT")))
(defconst agentic-work--sub-keys
  '((?o . nil) (?p . "INPROGRESS") (?f . "FOLLOWING") (?b . "BLOCKED") (?d . "DONE") (?w . "WONT")))
(defconst agentic-work--subtasks "\u0001subtasks")
(defconst agentic-work--more-done "\u0001more-done")

(defvar agentic-work--conn nil "The jsonrpc connection to the bridge.")
(defvar agentic-work--snap nil "Latest snapshot (plist) from the service.")
(defvar agentic-work--refs [] "refs[line] from the last render (0-based lines).")
(defvar agentic-work--open (make-hash-table :test 'equal) "Mission id -> open?")
(defvar agentic-work--sub-open (make-hash-table :test 'equal) "subKey -> open?")
(defvar agentic-work--attn-open (make-hash-table :test 'equal) "NEEDS YOU group -> open?")
(defvar agentic-work--default-fold 0 "0 missions only … 3 everything open.")
(defvar agentic-work--show-done nil)
(defvar agentic-work--show-recurring nil)
(defvar agentic-work--open-recurring (make-hash-table :test 'equal))
(defvar agentic-work--show-others nil)
(defvar agentic-work--show-archived nil)
(defvar agentic-work--show-all-attention nil)
(defvar agentic-work--sort-by-state t "Whether the outline shows open work in state order.")
(defvar agentic-work--filter nil "nil or a plist (:kind \"state\" :value \"BLOCKED\").")
(defvar agentic-work--pin nil "Identity of the row the cursor should land on after the next render.")
(defvar agentic-work--render-timer nil)

(defun agentic-work--true (v) "Non-nil when JSON value V is true." (and v (not (eq v :json-false))))

;; ------------------------------------------------------------------ connection

(defun agentic-work--root ()
  (or agentic-work-root (user-error "Set `agentic-work-root' to your work folder")))

(defun agentic-work--connection ()
  "Return a live connection, starting the bridge (and the service) if needed."
  (if (and agentic-work--conn (jsonrpc-running-p agentic-work--conn))
      agentic-work--conn
    (let* ((bridge (expand-file-name "service/bridge.mjs" agentic-work--plugin-dir))
           (proc (make-process
                  :name "agentic-work-bridge"
                  :command (list agentic-work-node bridge "--root" (expand-file-name (agentic-work--root)) "--actor" "human")
                  :connection-type 'pipe
                  :coding 'utf-8-emacs-unix
                  :noquery t
                  :stderr (get-buffer-create " *agentic-work-stderr*"))))
      (setq agentic-work--conn
            (make-instance 'jsonrpc-process-connection
                           :name "agentic-work"
                           :process proc
                           :events-buffer-config '(:size 0)
                           :notification-dispatcher #'agentic-work--on-notification
                           :request-dispatcher #'agentic-work--on-request
                           :on-shutdown (lambda (_) (setq agentic-work--conn nil))))
      (setq agentic-work--snap (jsonrpc-request agentic-work--conn :work/snapshot (make-hash-table) :timeout 60))
      agentic-work--conn)))

(defun agentic-work--on-notification (_conn method params)
  (when (eq method 'work/changed)
    (setq agentic-work--snap params)
    (agentic-work--schedule-render)))

(defun agentic-work--on-request (_conn method _params)
  (jsonrpc-error :code -32601 :message (format "not handled in Emacs: %s" method)))

(defun agentic-work--call (method params)
  "Send METHOD with PARAMS (a plist) and return the result."
  (jsonrpc-request (agentic-work--connection) method params :timeout 60))

(defun agentic-work--msg (fmt &rest args)
  (let ((message-log-max nil)) (apply #'message (concat "Agentic Work: " fmt) args)))

;; ------------------------------------------------------------------ render

(defun agentic-work--bools (table)
  "TABLE (key -> elisp bool) as a hash table JSON can carry."
  (let ((h (make-hash-table :test 'equal)))
    (maphash (lambda (k v) (puthash k (if v t :json-false) h)) table)
    h))

(defun agentic-work--view-params ()
  (list :open (agentic-work--bools agentic-work--open)
        :subOpen (agentic-work--bools agentic-work--sub-open)
        :attnOpen (agentic-work--bools agentic-work--attn-open)
        :defaultFold agentic-work--default-fold
        :showDone (if agentic-work--show-done t :json-false)
        :showRecurring (if agentic-work--show-recurring t :json-false)
        :openRecurring (agentic-work--bools agentic-work--open-recurring)
        :showOthers (if agentic-work--show-others t :json-false)
        :showArchived (if agentic-work--show-archived t :json-false)
        :showAllAttention (if agentic-work--show-all-attention t :json-false)
        :sortByState (if agentic-work--sort-by-state t :json-false)
        :filter agentic-work--filter))

(defun agentic-work--ident (ref)
  "What makes REF the same row across renders (line numbers move)."
  (when ref
    (list (plist-get ref :kind) (plist-get ref :id) (plist-get ref :key) (plist-get ref :which)
          (plist-get ref :subText) (plist-get ref :group) (plist-get ref :moreDoneOf)
          (agentic-work--true (plist-get ref :head)) (agentic-work--true (plist-get ref :subWhy))
          (agentic-work--true (plist-get ref :blocked)) (agentic-work--true (plist-get ref :waiting))
          (agentic-work--true (plist-get ref :queue)) (plist-get ref :parent) (plist-get ref :parentSub))))

(defun agentic-work--head-ident (kind id &optional key)
  (list kind id key nil nil nil nil t nil nil nil nil nil nil))

(defun agentic-work--schedule-render ()
  (when (get-buffer agentic-work--buffer)
    (when agentic-work--render-timer (cancel-timer agentic-work--render-timer))
    (setq agentic-work--render-timer (run-with-idle-timer 0.05 nil #'agentic-work--render))))

(defun agentic-work--render (&optional pin)
  "Ask the service for the outline and draw it; the cursor stays on its row (or PIN)."
  (when pin (setq agentic-work--pin pin))
  (when-let* ((buf (get-buffer agentic-work--buffer)))
    (jsonrpc-async-request
     (agentic-work--connection) :work/outline (agentic-work--view-params)
     :success-fn (lambda (res) (when (buffer-live-p buf) (agentic-work--draw buf res)))
     :error-fn (lambda (err) (agentic-work--msg "%s" (plist-get err :message)))
     :deferred 'agentic-work-outline)))

(defun agentic-work--draw (buf res)
  (with-current-buffer buf
    (let* ((inhibit-read-only t)
           (want (or agentic-work--pin (agentic-work--ident (agentic-work--ref))))
           (old-line (line-number-at-pos))
           (col (current-column))
           (wins (mapcar (lambda (w) (cons w (with-selected-window w (count-screen-lines (window-start) (point)))))
                         (get-buffer-window-list buf nil t)))
           (refs (plist-get res :refs))
           target)
      (setq agentic-work--pin nil)
      (erase-buffer)
      (insert (plist-get res :text))
      (setq agentic-work--refs refs)
      (agentic-work--fontify refs)
      (dotimes (i (length refs))
        (when (and (not target) want (equal (agentic-work--ident (aref refs i)) want)) (setq target (1+ i))))
      ;; The row may have folded away: land on its mission's head, else the same line.
      (unless target
        (let ((id (nth 1 want)) (parent (nth 12 want)))
          (dotimes (i (length refs))
            (let ((r (aref refs i)))
              (when (and (not target) r (agentic-work--true (plist-get r :head))
                         (member (plist-get r :id) (delq nil (list id parent))))
                (setq target (1+ i)))))))
      (goto-char (point-min))
      (forward-line (1- (or target old-line)))
      (move-to-column col)
      (dolist (w wins)
        (when (window-live-p w)
          (set-window-point w (point))
          (with-selected-window w (recenter (max 0 (cdr w)))))))))

(defun agentic-work--fontify (refs)
  (save-excursion
    (goto-char (point-min))
    (let ((i 0))
      (while (not (eobp))
        (let* ((r (and (< i (length refs)) (aref refs i)))
               (kind (plist-get r :kind))
               (bol (line-beginning-position)) (eol (line-end-position))
               (text (buffer-substring-no-properties bol eol)))
          (cond
           ((= i 0) (put-text-property bol eol 'face 'agentic-work-header))
           ((and (not r) (string-match-p "\\`[A-Z][A-Z /]+\\( (\\|\\'\\)" text))
            (put-text-property bol eol 'face 'agentic-work-section))
           ((equal kind "toggle") (put-text-property bol eol 'face 'agentic-work-section))
           ((or (agentic-work--true (plist-get r :subWhy)) (agentic-work--true (plist-get r :blocked))
                (agentic-work--true (plist-get r :waiting)))
            (put-text-property bol eol 'face 'agentic-work-why))
           (t
            (when (agentic-work--true (plist-get r :dim)) (put-text-property bol eol 'face 'agentic-work-dim))
            (when (and (member kind '("mission" "inbox"))
                       (or (agentic-work--true (plist-get r :head)) (plist-get r :subText))
                       (string-match "\\_<\\(INPROGRESS\\|FOLLOWING\\|BLOCKED\\|INBOX\\|LATER\\|SOME_DAY\\|DONE\\|WONT\\)\\_>" text))
              (put-text-property (+ bol (match-beginning 1)) (+ bol (match-end 1)) 'face
                                 (cdr (assoc (match-string 1 text) agentic-work--keyword-faces))))
            (when (and (member kind '("session" "attn-group")) (string-match "\\_<\\(approve\\|answer\\)\\_>" text))
              (put-text-property (+ bol (match-beginning 1)) (+ bol (match-end 1)) 'face 'agentic-work-attention))))
          (let ((start 0))
            (while (string-match "●\\|↗ [0-9]+" text start)
              (put-text-property (+ bol (match-beginning 0)) (+ bol (match-end 0)) 'face
                                 (if (string-prefix-p "●" (match-string 0 text)) 'agentic-work-unread 'agentic-work-links))
              (setq start (match-end 0)))))
        (setq i (1+ i))
        (forward-line 1)))))

(defun agentic-work--ref (&optional line)
  "The ref of LINE (default: the cursor's line)."
  (let ((i (1- (or line (line-number-at-pos)))))
    (and (>= i 0) (< i (length agentic-work--refs)) (aref agentic-work--refs i))))

;; ------------------------------------------------------------------ helpers over the snapshot

(defun agentic-work--missions () (append (plist-get agentic-work--snap :missions) nil))
(defun agentic-work--inbox () (append (plist-get agentic-work--snap :inbox) nil))
(defun agentic-work--sessions () (append (plist-get agentic-work--snap :sessions) nil))
(defun agentic-work--mission (id) (cl-find id (agentic-work--missions) :key (lambda (m) (plist-get m :id)) :test #'equal))
(defun agentic-work--session (id) (cl-find id (agentic-work--sessions) :key (lambda (s) (plist-get s :id)) :test #'equal))
(defun agentic-work--sub-p (r) (and (equal (plist-get r :kind) "mission") (plist-get r :subText) t))

(defun agentic-work--target (r)
  (if (equal (plist-get r :kind) "mission")
      (list :kind "mission" :id (plist-get r :id))
    (list :kind "inbox" :key (plist-get r :key))))

(defun agentic-work--item-state (r)
  (plist-get (if (equal (plist-get r :kind) "mission")
                 (agentic-work--mission (plist-get r :id))
               (cl-find (plist-get r :key) (agentic-work--inbox) :key (lambda (i) (plist-get i :key)) :test #'equal))
             :state))

(defun agentic-work--need (kinds)
  (let ((r (agentic-work--ref)))
    (if (and r (member (plist-get r :kind) kinds)) r
      (agentic-work--msg "nothing to act on here") nil)))

(defun agentic-work--sub-key (id text) (concat id "\0" text))

(defun agentic-work--fold-get (table key level)
  (pcase (gethash key table 'unset) ('unset (>= agentic-work--default-fold level)) (v v)))

(defun agentic-work--update (r op &optional pin)
  (when pin (setq agentic-work--pin pin))
  (agentic-work--call :work/update (list :target (agentic-work--target r) :op op)))

;; ------------------------------------------------------------------ folding

(defun agentic-work-cycle ()
  "Open or close what is under the cursor (TAB)."
  (interactive)
  (let* ((r (agentic-work--ref)) (kind (plist-get r :kind)) (id (plist-get r :id)))
    (cond
     ((not r) nil)
     ((equal kind "toggle") (agentic-work--toggle-section (plist-get r :which)))
     ((or (equal kind "recurring") (plist-get r :routineId))
      (let* ((routine (or (plist-get r :routineId) id))
             (entry (cl-find routine (append (plist-get agentic-work--snap :recurring) nil)
                             :key (lambda (item) (plist-get item :id)) :test #'equal)))
        (puthash routine (not (gethash routine agentic-work--open-recurring)) agentic-work--open-recurring)
        (agentic-work--render
         (agentic-work--ident (list :kind "recurring" :id routine :head t :subText (plist-get entry :subtask))))))
     ((equal kind "attn-group")
      (puthash id (not (gethash id agentic-work--attn-open)) agentic-work--attn-open)
      (agentic-work--render))
     ((and (equal kind "session") (agentic-work--true (plist-get r :queue)) (plist-get r :group))
      (puthash (plist-get r :group) nil agentic-work--attn-open)
      (agentic-work--render (list "attn-group" (plist-get r :group) nil nil nil nil nil t nil nil nil nil nil nil)))
     ((and (equal kind "mission") (agentic-work--true (plist-get r :head)))
      (let ((m (agentic-work--mission id)))
        (when (and m (or (> (length (plist-get m :subtaskList)) 0) (> (length (plist-get m :sessions)) 0)
                         (plist-get m :blockedBy) (plist-get m :waitingOn) (plist-get m :reason)))
          (puthash id (not (agentic-work--fold-get agentic-work--open id 1)) agentic-work--open))
        (agentic-work--render)))
     ((and (equal kind "mission") (member (plist-get r :group) (list agentic-work--subtasks agentic-work--more-done)))
      (let* ((g (plist-get r :group))
             (k (agentic-work--sub-key id (if (plist-get r :moreDoneOf) (concat agentic-work--more-done "\0" (plist-get r :moreDoneOf)) g))))
        (puthash k (not (agentic-work--fold-get agentic-work--sub-open k (if (equal g agentic-work--subtasks) 2 3))) agentic-work--sub-open)
        (agentic-work--render)))
     ((agentic-work--sub-p r)
      (when (or (agentic-work--true-num (plist-get r :subSessions)) (agentic-work--true-num (plist-get r :subKids)))
        (let ((k (agentic-work--sub-key id (plist-get r :subText))))
          (puthash k (not (agentic-work--fold-get agentic-work--sub-open k 2)) agentic-work--sub-open)
          (agentic-work--render))))
     ((and (equal kind "session") (plist-get r :parentSub))
      (puthash (agentic-work--sub-key (plist-get r :parent) (plist-get r :parentSub)) nil agentic-work--sub-open)
      (agentic-work--render (list "mission" (plist-get r :parent) nil nil (plist-get r :parentSub) nil nil nil nil nil nil nil nil nil)))
     ((or (equal kind "mission") (plist-get r :parent))
      (let ((mid (if (equal kind "mission") id (plist-get r :parent))))
        (puthash mid nil agentic-work--open)
        (agentic-work--render (agentic-work--head-ident "mission" mid))))
     ((plist-get r :under) (agentic-work--toggle-section (plist-get r :under))))))

(defun agentic-work--true-num (v) (and (numberp v) (> v 0)))

(defun agentic-work--toggle-section (which)
  (pcase which
    ("done" (setq agentic-work--show-done (not agentic-work--show-done)))
    ("recurring" (setq agentic-work--show-recurring (not agentic-work--show-recurring)))
    ("others" (setq agentic-work--show-others (not agentic-work--show-others)))
    ("archived" (setq agentic-work--show-archived (not agentic-work--show-archived)))
    ("attn" (setq agentic-work--show-all-attention (not agentic-work--show-all-attention))))
  (agentic-work--render (list "toggle" nil nil which nil nil nil nil nil nil nil nil nil nil)))

(defun agentic-work-fold-level (level)
  "Fold everything to LEVEL: 1 missions, 2 with sessions, 3 subtasks, 4 all."
  (interactive "p")
  (setq agentic-work--default-fold (max 0 (min 3 (1- level))))
  (clrhash agentic-work--open)
  (clrhash agentic-work--sub-open)
  (let ((r (agentic-work--ref)))
    (agentic-work--render
     (when (and r (= agentic-work--default-fold 0) (not (agentic-work--true (plist-get r :head)))
                (or (plist-get r :parent) (equal (plist-get r :kind) "mission")))
       (agentic-work--head-ident "mission" (or (plist-get r :parent) (plist-get r :id)))))))

(defun agentic-work-fold-1 () "Missions only." (interactive) (agentic-work-fold-level 1))
(defun agentic-work-fold-2 () "Missions with their sessions." (interactive) (agentic-work-fold-level 2))
(defun agentic-work-fold-3 () "Subtasks open." (interactive) (agentic-work-fold-level 3))
(defun agentic-work-fold-4 () "Everything open." (interactive) (agentic-work-fold-level 4))
(defun agentic-work-cycle-all ()
  "Cycle the four fold levels (S-TAB)."
  (interactive)
  (agentic-work-fold-level (1+ (% (1+ agentic-work--default-fold) 4))))

;; ------------------------------------------------------------------ navigation

(defun agentic-work--heading-p (r)
  (and r (or (agentic-work--true (plist-get r :head)) (equal (plist-get r :kind) "toggle"))))

(defun agentic-work-next-heading (&optional dir)
  "Next mission, inbox item or section line (C-c n)."
  (interactive)
  (let ((dir (or dir 1)) (j (+ (line-number-at-pos) (or dir 1))) found)
    (while (and (not found) (>= j 1) (<= j (length agentic-work--refs)))
      (when (agentic-work--heading-p (agentic-work--ref j)) (setq found j))
      (setq j (+ j dir)))
    (when found (goto-char (point-min)) (forward-line (1- found)))))

(defun agentic-work-previous-heading () "Previous heading (C-c p)." (interactive) (agentic-work-next-heading -1))

(defun agentic-work-parent-heading ()
  "The row this one belongs to (C-c u)."
  (interactive)
  (let* ((r (agentic-work--ref))
         (want (cond ((plist-get r :routineId) (list :id (plist-get r :routineId) :head t))
                     ((equal (plist-get r :kind) "recurring") (list :toggle "recurring"))
                     ((plist-get r :parentSub) (list :id (plist-get r :parent) :subText (plist-get r :parentSub)))
                     ((plist-get r :parent) (list :id (plist-get r :parent) :head t))
                     ((and (agentic-work--sub-p r) (plist-get r :subParent)) (list :id (plist-get r :id) :subText (plist-get r :subParent)))
                     ((and (equal (plist-get r :kind) "mission") (not (agentic-work--true (plist-get r :head))))
                      (list :id (plist-get r :id) :head t))))
         (j (1- (line-number-at-pos))) found)
    (while (and want (not found) (>= j 1))
      (let ((x (agentic-work--ref j)))
        (when (and x (if-let* ((section (plist-get want :toggle)))
                         (equal (plist-get x :which) section)
                       (and (equal (plist-get x :id) (plist-get want :id))
                            (if (plist-get want :head) (agentic-work--true (plist-get x :head))
                              (and (equal (plist-get x :subText) (plist-get want :subText))
                                   (not (plist-get x :group))
                                   (not (agentic-work--true (plist-get x :subWhy))))))))
          (setq found j)))
      (setq j (1- j)))
    (if found (progn (goto-char (point-min)) (forward-line (1- found)))
      (agentic-work--msg "already at the top level"))))

;; ------------------------------------------------------------------ states and order

(defun agentic-work--read-reason (state)
  (let ((why (string-trim (read-string (format "Why %s? " state)))))
    (if (string-empty-p why) (user-error "A reason is required") why)))

(defun agentic-work--apply-state (r state)
  (let ((note (when (member state agentic-work--reason-states) (agentic-work--read-reason state))))
    (if (agentic-work--sub-p r)
        (agentic-work--update r (append (list :type "setSubtaskState" :index (plist-get r :sub) :state state)
                                        (when note (list :note note)))
                              (agentic-work--ident r))
      (agentic-work--update r (append (list :type "setState" :state state) (when note (list :note note)))
                            (agentic-work--head-ident (plist-get r :kind) (plist-get r :id) (plist-get r :key))))))

(defun agentic-work-set-state ()
  "Pick a state with its fast key (C-c t)."
  (interactive)
  (when-let* ((r (agentic-work--need '("mission" "inbox"))))
    (let* ((sub (agentic-work--sub-p r))
           (keys (if sub agentic-work--sub-keys agentic-work--state-keys))
           (prompt (mapconcat (lambda (k) (format "[%c] %s" (car k) (or (cdr k) "open"))) keys "  "))
           (c (read-char-choice (concat prompt ": ") (mapcar #'car keys))))
      (agentic-work--apply-state r (cdr (assq c keys))))))

(defun agentic-work--cycle-state (dir)
  (when-let* ((r (agentic-work--need '("mission" "inbox"))))
    (if (agentic-work--sub-p r)
        (let* ((l agentic-work--sub-cycle) (i (or (cl-position (plist-get r :subState) l :test #'equal) 0)))
          (agentic-work--apply-state r (nth (mod (+ i dir) (length l)) l)))
      (let* ((cur (agentic-work--item-state r))
             (l (if (member cur agentic-work--cycle) agentic-work--cycle agentic-work--attention-order))
             (i (or (cl-position cur l :test #'equal) 0)))
        (agentic-work--apply-state r (nth (mod (+ i dir) (length l)) l))))))

(defun agentic-work-state-next () "Next state (S-right)." (interactive) (agentic-work--cycle-state 1))
(defun agentic-work-state-prev () "Previous state (S-left)." (interactive) (agentic-work--cycle-state -1))

(defun agentic-work--move (dir)
  (when-let* ((r (agentic-work--need '("mission" "inbox" "session"))))
    (cond
     ((equal (plist-get r :kind) "session")
      (let* ((m (and (plist-get r :parent) (agentic-work--mission (plist-get r :parent))))
             (known (mapcar (lambda (x) (plist-get x :text)) (plist-get m :subtaskList)))
             (group (cl-remove-if-not
                     (lambda (x) (let ((st (plist-get x :subtask)))
                                   (if (plist-get r :parentSub) (equal st (plist-get r :parentSub))
                                     (or (not st) (not (member st known))))))
                     (append (plist-get m :sessions) nil)))
             (i (cl-position (plist-get r :id) group :key (lambda (x) (plist-get x :id)) :test #'equal))
             (other (and i (>= (+ i dir) 0) (nth (+ i dir) group))))
        (if (not m) (agentic-work--msg "only sessions under a mission can be moved")
          (when other
            (setq agentic-work--pin (agentic-work--ident r))
            (agentic-work--call :work/swapSessions (list :mission (plist-get m :id) :id (plist-get r :id) :other (plist-get other :id)))))))
     ((agentic-work--sub-p r)
      (let* ((m (agentic-work--mission (plist-get r :id)))
             (list (append (plist-get m :subtaskList) nil))
             (tk (cl-find (plist-get r :sub) list :key (lambda (x) (plist-get x :index))))
             (open (mapcar (lambda (x) (plist-get x :index))
                           (cl-remove-if-not (lambda (x) (and (equal (plist-get x :parent) (plist-get tk :parent))
                                                              (not (agentic-work--true (plist-get x :done)))))
                                             list)))
             (k (cl-position (plist-get r :sub) open))
             (other (and k (>= (+ k dir) 0) (nth (+ k dir) open))))
        (cond ((or (not tk) (agentic-work--true (plist-get tk :done))) (agentic-work--msg "done subtasks keep their order; move an open one"))
              (other (setq agentic-work--pin (agentic-work--ident r))
                     (agentic-work--call :work/swapSubtasks (list :mission (plist-get m :id) :index (plist-get r :sub) :other other))))))
     ((and (equal (plist-get r :kind) "mission") (not (agentic-work--true (plist-get r :head)))) nil)
     (t (agentic-work--update r (append (list :type "move" :dir dir) (when agentic-work--sort-by-state (list :scope "state")))
                              (agentic-work--head-ident (plist-get r :kind) (plist-get r :id) (plist-get r :key)))))))

(defun agentic-work-move-up () "Move the row up (S-up)." (interactive) (agentic-work--move -1))
(defun agentic-work-move-down () "Move the row down (S-down)." (interactive) (agentic-work--move 1))

(defun agentic-work--indent (dir)
  (let ((r (agentic-work--ref)))
    (if (not (agentic-work--sub-p r)) (agentic-work--msg "only subtasks nest")
      (agentic-work--update r (list :type "indentSubtask" :index (plist-get r :sub) :dir dir) (agentic-work--ident r)))))

(defun agentic-work-indent-in () "Make the subtask a child of the one above (M-right)." (interactive) (agentic-work--indent 1))
(defun agentic-work-indent-out () "Move the subtask one level out (M-left)." (interactive) (agentic-work--indent -1))

(defun agentic-work-toggle-sort ()
  "Sort by attention (BLOCKED, FOLLOWING, INPROGRESS…) or back to your order (S)."
  (interactive)
  (setq agentic-work--sort-by-state (not agentic-work--sort-by-state))
  (agentic-work--render)
  (agentic-work--msg (if agentic-work--sort-by-state "sorted by state" "your own order")))

;; ------------------------------------------------------------------ adding things

(defun agentic-work-add-subtask (&optional sibling)
  "Add a subtask to the mission (s); with SIBLING, right after this subtask (M-RET)."
  (interactive)
  (when-let* ((r (agentic-work--need '("mission"))))
    (let ((text (string-trim (read-string "Subtask: "))))
      (unless (string-empty-p text)
        (agentic-work--update r (append (list :type "addSubtask" :text text)
                                        (when (and sibling (agentic-work--sub-p r)) (list :after (plist-get r :sub)))))))))

(defun agentic-work-add-sibling () "New subtask after this one (M-RET)." (interactive) (agentic-work-add-subtask t))

(defun agentic-work-progress ()
  "Add a progress line to the mission (p)."
  (interactive)
  (when-let* ((r (agentic-work--need '("mission"))))
    (let ((text (string-trim (read-string "Progress: "))))
      (unless (string-empty-p text) (agentic-work--update r (list :type "appendProgress" :text text))))))

;;;###autoload
(defun agentic-work-capture ()
  "Capture a line to the inbox (c).  Tags go at the end, org-style: :tag1:tag2:."
  (interactive)
  (let* ((line (string-trim (read-string "Capture: ")))
         (m (string-match "\\`\\(.*?\\)\\s-*\\(:[[:alnum:]_:-]+:\\)?\\'" line))
         (title (if m (match-string 1 line) line))
         (tags (and m (match-string 2 line) (split-string (match-string 2 line) ":" t))))
    (unless (string-empty-p title)
      (agentic-work--call :work/capture (list :title title :tags (vconcat tags)))
      (agentic-work--msg "captured"))))

(defun agentic-work-toggle-done ()
  "Complete a due routine or tick a subtask (C-c C-c)."
  (interactive)
  (let ((r (agentic-work--ref)))
    (cond
     ((equal (plist-get r :kind) "recurring")
      (if-let* ((due (plist-get r :due)))
          (agentic-work--call :work/completeRecurring (list :id (plist-get r :id) :due due))
        (agentic-work--msg "no manual occurrence is due on this line")))
     ((agentic-work--sub-p r)
      (agentic-work--update r (list :type "checkSubtask" :text (plist-get r :subText)
                                   :done (if (agentic-work--true (plist-get r :subDone)) :json-false t))
                            (agentic-work--ident r)))
     (t (agentic-work--msg "put the cursor on a subtask or due routine")))))

;; ------------------------------------------------------------------ opening

(defun agentic-work--open-url (url)
  (if (eq system-type 'darwin) (call-process "open" nil 0 nil url) (browse-url url)))

(defun agentic-work--open-session (s)
  (let ((provider (plist-get s :provider)) (id (plist-get s :id)))
    (pcase provider
      ("codex" (agentic-work--open-url (concat "codex://threads/" id)))
      ("claude" (agentic-work--open-url (concat "claude://resume?session=" id)))
      (_ (let ((res (agentic-work--call :work/openSession (list :provider provider :id id))))
           (unless (agentic-work--true (plist-get res :ok))
             (agentic-work--msg (if (equal (plist-get res :reason) "no-window")
                                    (format "open %s in VS Code, then the chat opens there" (plist-get res :cwd))
                                  "open it from VS Code's chat sessions view"))))))
    (when (equal (plist-get (agentic-work--session id) :status) "unread")
      (agentic-work--call :work/ackSession (list :provider provider :id id)))))

(defun agentic-work-open-main ()
  "Open the first session of the mission or subtask, or the session under the cursor (o)."
  (interactive)
  (when-let* ((r (agentic-work--ref)))
    (if (equal (plist-get r :kind) "session")
        (agentic-work--open-session r)
      (let* ((id (if (equal (plist-get r :kind) "mission") (plist-get r :id) (plist-get r :parent)))
             (all (append (plist-get (agentic-work--mission id) :sessions) nil))
             (own (when (agentic-work--sub-p r) (cl-remove-if-not (lambda (x) (equal (plist-get x :subtask) (plist-get r :subText))) all)))
             (pick (lambda (l) (or (cl-find-if-not (lambda (x) (agentic-work--true (plist-get x :archived))) l) (car l))))
             (s (or (and own (funcall pick own)) (funcall pick all))))
        (if s (agentic-work--open-session s)
          (agentic-work--msg "no session linked to this mission yet (l links one)"))))))

(defun agentic-work-open ()
  "Open the row: a mission's file (at the subtask), the inbox, a session in its app (RET)."
  (interactive)
  (let* ((r (agentic-work--ref)) (kind (plist-get r :kind)))
    (cond
     ((not r) nil)
     ((member kind '("toggle" "attn-group")) (agentic-work-cycle))
     ((equal kind "session") (agentic-work--open-session r))
     ((or (equal kind "mission") (and (equal kind "recurring") (plist-get r :mission)))
      (let ((mission (or (plist-get r :mission) (plist-get r :id))))
        (find-file-other-window (expand-file-name (concat "missions/" mission "/mission.md") (agentic-work--root))))
      (when-let* ((text (plist-get r :subText)))
        (goto-char (point-min))
        (when (re-search-forward "^##\\s-+subtasks" nil t)
          (re-search-forward (concat "^\\s-*- \\(?:\\(?:INPROGRESS\\|FOLLOWING\\|BLOCKED\\|DONE\\|WONT\\) \\|\\[.\\] \\)?" (regexp-quote text)) nil t)
          (beginning-of-line))))
     ((plist-get r :thread) (agentic-work--open-url (concat "codex://threads/" (plist-get r :thread))))
     ((and (equal kind "recurring-run") (plist-get r :url)) (agentic-work--open-url (plist-get r :url)))
     ((equal kind "recurring") (find-file-other-window (expand-file-name "recurring.md" (agentic-work--root))))
     ((equal kind "inbox")
      (find-file-other-window (expand-file-name "inbox.md" (agentic-work--root)))
      (let ((it (cl-find (plist-get r :key) (agentic-work--inbox) :key (lambda (i) (plist-get i :key)) :test #'equal)))
        (goto-char (point-min)) (forward-line (or (plist-get it :line) 0)))))))

(defun agentic-work--link-target (l mission)
  (pcase (plist-get l :kind)
    ("jira" (or (plist-get l :url) (and agentic-work-jira-url (concat (string-remove-suffix "/" agentic-work-jira-url) "/" (plist-get l :key)))))
    ("note" (let ((p (plist-get l :path)))
              (if (and mission (not (file-name-absolute-p p)))
                  (expand-file-name (concat "missions/" mission "/" p) (agentic-work--root))
                p)))
    (_ (plist-get l :url))))

(defun agentic-work--link-label (l)
  (let ((short (lambda (repo) (car (last (split-string (or repo "") "/"))))))
    (concat
     (or (plist-get l :label)
         (pcase (plist-get l :kind)
           ("pr" (format "PR %s" (plist-get l :number)))
           ("issue" (format "Issue %s" (plist-get l :number)))
           ("jira" (plist-get l :key))
           ("teams" "Teams message")
           ("note" (plist-get l :path))
           ("github" (or (plist-get l :path) (funcall short (plist-get l :repo))))
           (_ (or (plist-get l :host) (plist-get l :url)))))
     (pcase (plist-get l :kind)
       ((or "pr" "issue") (concat "  · " (funcall short (plist-get l :repo))))
       (k (concat "  · " k))))))

(defun agentic-work-open-link ()
  "Pick one of the row's links and open it (C-c o)."
  (interactive)
  (let* ((r (agentic-work--ref))
         (links (append (plist-get r :links) nil))
         (mission (and (equal (plist-get r :kind) "mission") (plist-get r :id))))
    (if (not links) (agentic-work--msg "no links on this line")
      (let* ((choices (mapcar (lambda (l) (cons (agentic-work--link-label l) l)) links))
             (l (cdr (assoc (completing-read "Open link: " choices nil t) choices)))
             (target (agentic-work--link-target l mission)))
        (cond ((not target) (agentic-work--msg "no target (set agentic-work-jira-url)"))
              ((equal (plist-get l :kind) "note") (find-file-other-window target))
              (t (agentic-work--open-url target)))))))

;; ------------------------------------------------------------------ sessions

(defun agentic-work--session-label (s)
  (format "%-8s %s  · %s" (or (plist-get s :status) "") (or (plist-get s :title) (plist-get s :id)) (plist-get s :provider)))

(defun agentic-work-ack ()
  "Mark the session (or every session of the NEEDS YOU line) as read (a)."
  (interactive)
  (let ((r (agentic-work--ref)))
    (cond
     ((equal (plist-get r :kind) "recurring-review")
      (agentic-work--call :work/reviewRecurring (list :id (plist-get r :id) :run (plist-get r :run))))
     ((equal (plist-get r :kind) "session")
      (agentic-work--call :work/ackSession (list :provider (plist-get r :provider) :id (plist-get r :id))))
     ((equal (plist-get r :kind) "attn-group")
      (dolist (x (append (plist-get r :sessions) nil))
        (agentic-work--call :work/ackSession (list :provider (plist-get x :provider) :id (plist-get x :id)))))
     (t (agentic-work--msg "a marks a session as read")))))

(defun agentic-work-link ()
  "Link a session to the mission (or subtask); on a loose session, pick its mission (l)."
  (interactive)
  (let ((r (agentic-work--ref)))
    (cond
     ((equal (plist-get r :kind) "mission")
      (let* ((linked (mapcar (lambda (x) (plist-get x :id)) (plist-get (agentic-work--mission (plist-get r :id)) :sessions)))
             (cands (cl-remove-if (lambda (s) (or (member (plist-get s :id) linked) (agentic-work--true (plist-get s :archived))))
                                  (agentic-work--sessions)))
             (choices (mapcar (lambda (s) (cons (agentic-work--session-label s) s)) cands))
             (s (cdr (assoc (completing-read "Link session: " choices nil t) choices))))
        (agentic-work--call :work/linkSession (append (list :mission (plist-get r :id) :provider (plist-get s :provider) :id (plist-get s :id))
                                                      (when (plist-get r :subText) (list :subtask (plist-get r :subText)))))))
     ((equal (plist-get r :kind) "session")
      (let* ((choices (mapcar (lambda (m) (cons (plist-get m :title) m)) (agentic-work--missions)))
             (m (cdr (assoc (completing-read "Link to mission: " choices nil t) choices))))
        (agentic-work--call :work/linkSession (list :mission (plist-get m :id) :provider (plist-get r :provider) :id (plist-get r :id)))))
     (t (agentic-work--msg "l links a session; go to a mission or a session")))))

(defun agentic-work-unlink ()
  "Unlink the session from its mission, or unarchive it (u)."
  (interactive)
  (let ((r (agentic-work--need '("session"))))
    (when r
      (cond ((agentic-work--true (plist-get (agentic-work--session (plist-get r :id)) :archived))
             (agentic-work--call :work/archiveSession (list :provider (plist-get r :provider) :id (plist-get r :id) :archive :json-false)))
            ((plist-get r :parent)
             (when (y-or-n-p "Unlink this session from its mission? ")
               (agentic-work--call :work/unlinkSession (list :mission (plist-get r :parent) :id (plist-get r :id)))))))))

(defun agentic-work-archive ()
  "Archive the session (also in Codex for Codex threads) (x)."
  (interactive)
  (when-let* ((r (agentic-work--need '("session"))))
    (agentic-work--call :work/archiveSession (list :provider (plist-get r :provider) :id (plist-get r :id)))))

;; ------------------------------------------------------------------ view, undo, history

(defun agentic-work-toggle-done-section () "Show / hide DONE and WONT (D)." (interactive) (agentic-work--toggle-section "done"))
(defun agentic-work-toggle-others () "Show / hide other sessions (U)." (interactive) (agentic-work--toggle-section "others"))
(defun agentic-work-toggle-archived () "Show / hide archived sessions (Z)." (interactive) (agentic-work--toggle-section "archived"))

(defun agentic-work-filter ()
  "Filter: needs you, a state, a tag or text; x clears (C-c f)."
  (interactive)
  (let ((c (read-char-choice "Filter: [n] needs you  [s] state  [t] tag  [/] text  [x] clear: " '(?n ?s ?t ?/ ?x))))
    (setq agentic-work--filter
          (pcase c
            (?n (list :kind "needs"))
            (?s (list :kind "state" :value (completing-read "State: " agentic-work--attention-order nil t)))
            (?t (list :kind "tag" :value (completing-read "Tag: " (delete-dups (apply #'append (mapcar (lambda (i) (append (plist-get i :tags) nil))
                                                                                                       (append (agentic-work--missions) (agentic-work--inbox))))))))
            (?/ (list :kind "text" :value (read-string "Text: ")))
            (?x nil)))
    (agentic-work--render)))

(defun agentic-work-undo (&optional redo)
  "Undo your latest change to the work items; agents' later changes stay (C-/)."
  (interactive)
  (let ((r (agentic-work--call :work/undo (list :redo (if redo t :json-false)))))
    (if (agentic-work--true (plist-get r :undone))
        (agentic-work--msg "%s %s · %s" (if redo "redid" "undid") (plist-get r :kind) (plist-get r :summary))
      (agentic-work--msg "%s" (plist-get r :reason)))))

(defun agentic-work-redo () "Redo your latest undo (C-?)." (interactive) (agentic-work-undo t))

(defun agentic-work-history ()
  "Recent changes to this mission (else all); pick one to undo it, whoever made it (C-c h)."
  (interactive)
  (let* ((r (agentic-work--ref))
         (mission (if (equal (plist-get r :kind) "mission") (plist-get r :id) (plist-get r :parent)))
         (list (append (agentic-work--call :work/history (append (list :limit 60) (when mission (list :mission mission)))) nil)))
    (if (not list) (agentic-work--msg "no changes recorded yet")
      (let* ((choices (mapcar (lambda (v) (cons (format "%s  %-14s %s · %s" (substring (or (plist-get v :ts) "") 0 16)
                                                        (plist-get v :kind) (plist-get v :actor) (plist-get v :summary))
                                                    v))
                              list))
             (v (cdr (assoc (completing-read "Undo change: " choices nil t) choices)))
             (u (agentic-work--call :work/undo (list :version (plist-get v :id)))))
        (agentic-work--msg (if (agentic-work--true (plist-get u :undone)) (format "undid %s by %s" (plist-get u :kind) (plist-get u :by))
                             (or (plist-get u :reason) "nothing undone")))))))

(defun agentic-work-refresh ()
  "Redraw from the service (g)."
  (interactive)
  (setq agentic-work--snap (agentic-work--call :work/snapshot (make-hash-table)))
  (agentic-work--render))

(defun agentic-work-help ()
  "Show every key."
  (interactive)
  (describe-keymap 'agentic-work-mode-map))

;; ------------------------------------------------------------------ mode

(defvar agentic-work-prefix-map
  (let ((m (make-sparse-keymap)))
    (define-key m "n" (cons "next heading" #'agentic-work-next-heading))
    (define-key m "p" (cons "previous heading" #'agentic-work-previous-heading))
    (define-key m "u" (cons "parent heading" #'agentic-work-parent-heading))
    (define-key m "t" (cons "state…" #'agentic-work-set-state))
    (define-key m "o" (cons "open link…" #'agentic-work-open-link))
    (define-key m "l" (cons "link session" #'agentic-work-link))
    (define-key m "f" (cons "filter…" #'agentic-work-filter))
    (define-key m "s" (cons "sort by state / own order" #'agentic-work-toggle-sort))
    (define-key m "h" (cons "history / undo…" #'agentic-work-history))
    (define-key m "c" (cons "capture to inbox" #'agentic-work-capture))
    (define-key m "?" (cons "all keys" #'agentic-work-help))
    (define-key m (kbd "C-c") (cons "tick subtask or due routine" #'agentic-work-toggle-done))
    (define-key m (kbd "C-t") (cons "state…" #'agentic-work-set-state))
    m)
  "C-c menu in the outline; which-key shows its labels.")

(defvar agentic-work-mode-map
  (let ((m (make-sparse-keymap)))
    (set-keymap-parent m special-mode-map)
    (define-key m (kbd "TAB") #'agentic-work-cycle)
    (define-key m (kbd "<backtab>") #'agentic-work-cycle-all)
    (define-key m (kbd "M-1") #'agentic-work-fold-1)
    (define-key m (kbd "M-2") #'agentic-work-fold-2)
    (define-key m (kbd "M-3") #'agentic-work-fold-3)
    (define-key m (kbd "M-4") #'agentic-work-fold-4)
    (define-key m (kbd "RET") #'agentic-work-open)
    (define-key m "o" #'agentic-work-open-main)
    (define-key m "t" #'agentic-work-set-state)
    (define-key m (kbd "S-<right>") #'agentic-work-state-next)
    (define-key m (kbd "S-<left>") #'agentic-work-state-prev)
    (define-key m (kbd "S-<up>") #'agentic-work-move-up)
    (define-key m (kbd "S-<down>") #'agentic-work-move-down)
    (define-key m (kbd "M-<up>") #'agentic-work-move-up)
    (define-key m (kbd "M-<down>") #'agentic-work-move-down)
    (define-key m (kbd "M-<right>") #'agentic-work-indent-in)
    (define-key m (kbd "M-<left>") #'agentic-work-indent-out)
    (define-key m (kbd "M-RET") #'agentic-work-add-sibling)
    (define-key m "s" #'agentic-work-add-subtask)
    (define-key m "p" #'agentic-work-progress)
    (define-key m "c" #'agentic-work-capture)
    (define-key m "a" #'agentic-work-ack)
    (define-key m "l" #'agentic-work-link)
    (define-key m "u" #'agentic-work-unlink)
    (define-key m "x" #'agentic-work-archive)
    (define-key m "S" #'agentic-work-toggle-sort)
    (define-key m "D" #'agentic-work-toggle-done-section)
    (define-key m "U" #'agentic-work-toggle-others)
    (define-key m "Z" #'agentic-work-toggle-archived)
    (define-key m "g" #'agentic-work-refresh)
    (define-key m (kbd "C-/") #'agentic-work-undo)
    (define-key m (kbd "C-_") #'agentic-work-undo)
    (define-key m [remap undo] #'agentic-work-undo)
    (define-key m (kbd "C-?") #'agentic-work-redo)
    (define-key m (kbd "C-M-_") #'agentic-work-redo)
    (define-key m "?" #'agentic-work-help)
    (define-key m (kbd "C-c") agentic-work-prefix-map)
    m)
  "Keys of the Getting Things Done outline.")

(define-derived-mode agentic-work-mode special-mode "GTD"
  "The Getting Things Done outline, served by the agentic-work service.
\\{agentic-work-mode-map}"
  (setq-local truncate-lines t)
  (setq-local revert-buffer-function (lambda (&rest _) (agentic-work-refresh)))
  (setq-local cursor-type 'bar)
  (hl-line-mode 1))

;;;###autoload
(defun agentic-work-outline ()
  "Open the Getting Things Done outline."
  (interactive)
  (agentic-work--connection)
  (let ((buf (get-buffer-create agentic-work--buffer)))
    (with-current-buffer buf
      (unless (derived-mode-p 'agentic-work-mode) (agentic-work-mode)))
    (pop-to-buffer-same-window buf)
    (agentic-work--render)))

;; Work files change under you (agents, the outline): keep their buffers in step.
(defun agentic-work--maybe-auto-revert ()
  (when (and agentic-work-root buffer-file-name
             (file-in-directory-p buffer-file-name (expand-file-name agentic-work-root)))
    (auto-revert-mode 1)))
(add-hook 'find-file-hook #'agentic-work--maybe-auto-revert)

(provide 'agentic-work)
;;; agentic-work.el ends here

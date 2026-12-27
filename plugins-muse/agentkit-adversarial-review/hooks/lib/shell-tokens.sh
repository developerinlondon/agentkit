# shellcheck shell=bash
# Shell command text read the way bash would split it, not pattern-matched over
# the raw text. agentkit_tokenize <max-separators> runs one linear awk pass
# over stdin that splits the command into simple segments on ; & && | || ( ) {
# } and unquoted newlines and tokenises each with shell quoting honoured and
# nothing expanded, so an unexpanded $(…) stays the literal text it is.
# Segments arrive \002-terminated with tokens \003-separated. A comment runs
# from an unquoted # at a token boundary to the end of its line. A
# substitution, `…` or $(…), opens a new segment even inside double quotes,
# since bash runs it. A heredoc body is data, not code: bash does not quote-
# parse it, so on << the delimiter is noted and the body lines are swallowed at
# the next unquoted newline. A segment still inside an open quote at the end is
# marked with a leading \005 and skipped, because bash refuses such a command
# outright. More separators than the budget allows yields a lone \006 record
# before any tokenising. A BSD awk measures the whole string on every substr
# and copies it on every concatenation, so characters are read from a split
# array and output is collected in one, never grown in place. The stream ends
# with a lone \007 record; a reader that never sees it is reading a tokenizer
# that died part-way. A second argument of 1 also reports what joined the
# segments, as \004<operator> records ("(q" and ")q" for a substitution inside
# double quotes), and keeps a brace inside a word and the & or | of a
# redirection as part of that word, and reads $\047...\047 with its escapes.
# It reports each git-naming part of a heredoc body line as a \010 record when
# a shell reads the body or it is written to a script; a heredoc whose end line
# never comes is read as commands.
agentkit_tokenize() {
	LC_ALL=C awk -v maxsep="$1" -v ops="${2:-0}" '
	function put(x) { buf[++nb] = x }
	function endtok() { if (intok) { put("\003"); intok = 0 } }
	function op(o) { if (ops) printf "\004%s\002", o }
	# only: the body is written to a script nothing here runs, so a directory
	# named inside a quoted string on the line is one that cannot be known.
	function body(line, only, p, w, j, k, np, nw, away) {
		if (line ~ /^[ \t]*#/) return
		away = only && line ~ /["\047]([^"\047]*[ \t;&|(])?cd[ \t]/
		np = split(line, p, /[;&|()`]+/)
		for (j = 1; j <= np; j++) {
			if (tolower(p[j]) !~ /git/) continue
			nw = split(p[j], w, /[ \t]+/)
			printf "\010%s", (away ? "?\003" : "")
			for (k = 1; k <= nw; k++) if (w[k] != "") printf "%s\003", w[k]
			printf "\002"
		}
	}
	function flush(mark, k) { printf "%s", mark; for (k = 1; k <= nb; k++) printf "%s", buf[k]; printf "\002"; nb = 0 }
	BEGIN { RS = "\001" }
	{
		s = $0; n = split(s, ch, ""); nb = 0; intok = 0; q = ""; nhd = 0; reopen = 0; sp = 0
		if (gsub(/[;&|(){}`\n]|<</, "&", s) > maxsep) { printf "\006\002"; exit }
		for (i = 1; i <= n; i++) {
			c = ch[i]
			if (q == "" && c == "#" && !intok) {
				while (i < n && ch[i + 1] != "\n") i++
				continue
			}
			if (q == "" && c == "<" && ch[i + 1] == "<" && ch[i + 2] == "<") {
				endtok(); i += 2; continue
			}
			if (q == "" && c == "<" && ch[i + 1] == "<") {
				endtok()
				i += 2; if (ch[i] == "-") i++
				while (ch[i] == " " || ch[i] == "\t") i++
				for (j = i; j <= n; j++) {
					c = ch[j]
					if (c == " " || c == "\t" || c == "\n" || c == ";" || c == "|" || c == "&" || c == ")") break
				}
				d = substr(s, i, j - i); gsub(/[\047"\\]/, "", d)
				hd[++nhd] = d; i = j - 1; continue
			}
			if (q == "" && c == "\n" && nhd > 0) {
				endtok(); flush("")
				# A body is data unless the line opening it names a shell or a script.
				for (j = i - 1; j > 0 && ch[j] != "\n"; j--) ;
				line = substr(s, j + 1, i - j - 1)
				shell = line ~ /(^|[;&|(){} \t\/`])(bash|sh|zsh|dash|ksh|ssh|su|xargs|source|eval)([ \t;&|<>)]|$)/ || line ~ /(^|[;&|(])[ \t]*[^ \t;&|<>"\047=]*\.(sh|bash|zsh)([ \t;&|<>)]|$)/
				# Otherwise a .sh name counts where the body is written to it, not
				# where another command on the line merely mentions it.
				file = ""
				if (match(line, /(>|(^|[ \t;&|])tee([ \t]+-a)?)[ \t]*["\047]?[^ \t;&|<>"\047]*\.(sh|bash|zsh)([ \t;&|<>)"\047]|$)/)) {
					file = substr(line, RSTART, RLENGTH)
					sub(/[ \t;&|<>)"\047]$/, "", file)
					sub(/^.*[ \t>\/"\047]/, "", file)
				}
				start = i; nl = 0; unended = 0
				for (h = 1; h <= nhd; h++) {
					found = 0
					while (i <= n) {
						for (j = i + 1; j <= n && ch[j] != "\n"; j++) ;
						line = substr(s, i + 1, j - i - 1); i = j
						t = line; sub(/^\t+/, "", t)
						if (t == hd[h]) { found = 1; break }
						held[++nl] = line
					}
					if (!found) unended = 1
				}
				# With no line ending it this was no heredoc: read on as commands.
				if (ops && unended) i = start
				else if (ops && (shell || file != "")) {
					only = !shell && !index(substr(s, i + 1), file)
					for (k = 1; k <= nl; k++) body(held[k], only)
				}
				nhd = 0; i--; continue
			}
			if (q != "") {
				if (c == q) { q = ""; ansi = 0 }
				else if (ansi && c == "\\") { i++; put(ch[i]) }
				else if (q == "\"" && (c == "`" || (c == "$" && ch[i + 1] == "("))) {
					endtok(); flush(""); op("(q"); q = ""
					st[++sp] = c == "`" ? "t" : "q"; reopen = 1
					if (c == "$") i++
				}
				else if (q == "\"" && c == "\\" && ch[i + 1] == "\n") { i++ }
				else if (q == "\"" && c == "\\") { i++; put(ch[i]) }
				else { put(c) }
				intok = 1; continue
			}
			if (c == "\047" || c == "\"") { ansi = ops && c == "\047" && ch[i - 1] == "$"; q = c; intok = 1; continue }
			if (c == "\\" && ch[i + 1] == "\n") { i++; continue }
			if (c == "\\") { i++; put(ch[i]); intok = 1; continue }
			if (c == " " || c == "\t") { endtok(); continue }
			if (ops && (c == "{" || c == "}") && (intok || (c == "{" && ch[i + 1] !~ /[ \t\n]/))) { put(c); intok = 1; continue }
			if (ops && c == "&" && (ch[i - 1] == ">" || ch[i - 1] == "<" || ch[i + 1] == ">")) { put(c); intok = 1; continue }
			if (ops && c == "|" && ch[i - 1] == ">") { put(c); intok = 1; continue }
			if (c == ";" || c == "|" || c == "&" || c == "(" || c == ")" || c == "{" || c == "}" || c == "`" || c == "\n") {
				endtok(); flush("")
				# With ops, substitutions nest: the stack says which ) ends a quoted
				# one. Without, the other callers keep the single flag they were built on.
				back = !ops && reopen && (c == "`" || c == ")")
				if (ops && sp) {
					if (c == "(") st[++sp] = "p"
					else if (c == ")" && st[sp] != "t") back = st[sp--] == "q"
					else if (c == "`" && st[sp] == "t") { sp--; back = 1 }
				}
				if (back) { op(")q"); q = "\""; reopen = 0; intok = 1; continue }
				d = ch[i + 1]
				if ((c == "&" && d == "&") || (c == "|" && d == "|")) { i++; op(c d) }
				else op(c)
				continue
			}
			put(c); intok = 1
		}
		endtok()
		flush(q != "" ? "\005" : "")
	}
	END { printf "\007\002" }'
}

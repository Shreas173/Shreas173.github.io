-- pandoc filter for scripts/import_tex.py: turns a mangamath chapter into the reader's markup.
--
-- import_tex.py rewrites every statement as
--     \begin{mmbox}\href{mmhead;GROUP;LABEL;NUMBER;ID}{TITLE} ... \end{mmbox}
-- because pandoc keeps links (and the math inside them) but drops unknown commands.
-- Here that becomes the same callout box a Markdown note gets from "> [!theorem] Title":
--     <div id=ID class="callout callout--GROUP"><div class="callout__label">LABEL NUMBER
--       <span class="callout__title">TITLE</span></div> ... </div>
-- A proof or solution with its own title has an empty LABEL: the title is the label.
--
-- Also: numbers sections and figures like the PDF does (the chapter number comes in as the
-- metadata field chapnum), and gives enumerate lists the class's (i) then (a) labels.

local prefix = ""

local function is_space(el)
  return el.t == "Space" or el.t == "SoftBreak" or el.t == "LineBreak"
end

local function callout(div)
  if not div.classes:includes("mmbox") then return nil end
  local first = div.content[1]
  if not first or (first.t ~= "Para" and first.t ~= "Plain") then return nil end
  local link = first.content[1]
  if not link or link.t ~= "Link" then return nil end
  local group, label, number, id = link.target:match("^mmhead;([^;]*);([^;]*);([^;]*);(.*)$")
  if not group then return nil end

  first.content:remove(1)
  while #first.content > 0 and is_space(first.content[1]) do first.content:remove(1) end
  if #first.content == 0 then div.content:remove(1) end

  local head = pandoc.Inlines({})
  if label == "" then
    head:extend(link.content)
  else
    head:insert(pandoc.Str(label))
    if number ~= "" then
      head:insert(pandoc.Space())
      head:insert(pandoc.Str(number))
    end
    if #link.content > 0 then
      head:insert(pandoc.Space())
      head:insert(pandoc.Span(link.content, { class = "callout__title" }))
    end
  end
  div.content:insert(1, pandoc.Div({ pandoc.Plain(head) }, { class = "callout__label" }))
  div.identifier = id
  div.classes = pandoc.List({ "callout", "callout--" .. group })
  div.attributes = { role = "note" }
  return div
end

local sec, sub, fig = 0, 0, 0

local function number_header(h)
  if h.level == 1 or h.classes:includes("unnumbered") then return nil end
  local num
  if h.level == 2 then
    sec, sub = sec + 1, 0
    num = prefix .. sec
  elseif h.level == 3 then
    sub = sub + 1
    num = prefix .. sec .. "." .. sub
  else
    return nil
  end
  h.content:insert(1, pandoc.Space())
  h.content:insert(1, pandoc.Span({ pandoc.Str(num) }, { class = "secnum" }))
  return h
end

local function number_figure(f)
  fig = fig + 1
  local num = prefix .. fig
  local alt = pandoc.utils.stringify(f.caption.long)
  if alt == "" then alt = "Figure " .. num end
  f = f:walk({
    Image = function(img)
      img.caption = { pandoc.Str(alt) }
      img.attributes.loading = "lazy"
      return img
    end,
  })
  local tag = pandoc.Span({ pandoc.Str("Figure " .. num) }, { class = "figure__label" })
  local blocks = f.caption.long
  if #blocks > 0 and (blocks[1].t == "Plain" or blocks[1].t == "Para") then
    blocks[1].content:insert(1, pandoc.Space())
    blocks[1].content:insert(1, tag)
  else
    f.caption.long = { pandoc.Plain({ tag }) }
  end
  f.identifier = f.identifier ~= "" and f.identifier or ("figure-" .. num:gsub("%.", "-"))
  return f
end

-- enumerate depth counts enumerates only, as in LaTeX: an itemize in between doesn't.
local function style_lists(blocks, depth)
  for _, b in ipairs(blocks) do
    if b.t == "OrderedList" then
      if b.style == "DefaultStyle" then
        b.style = depth == 0 and "LowerRoman" or (depth == 1 and "LowerAlpha" or "Decimal")
        b.delimiter = "TwoParens"
      end
      for _, item in ipairs(b.content) do style_lists(item, depth + 1) end
    elseif b.t == "BulletList" then
      for _, item in ipairs(b.content) do style_lists(item, depth) end
    elseif b.t == "Div" or b.t == "BlockQuote" then
      style_lists(b.content, depth)
    end
  end
end

function Pandoc(doc)
  local chapnum = doc.meta.chapnum and pandoc.utils.stringify(doc.meta.chapnum) or ""
  prefix = chapnum ~= "" and (chapnum .. ".") or ""
  doc = doc:walk({ Header = number_header, Figure = number_figure })
  doc = doc:walk({ Div = callout })
  style_lists(doc.blocks, 0)
  return doc
end

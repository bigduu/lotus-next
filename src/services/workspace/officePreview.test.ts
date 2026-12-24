import { test, expect } from "vitest"
import { officePreview } from "./officePreview"

test("PowerPoint uses actual slide order, without following external links or reading notes", () => {
  const pages = officePreview({
    "ppt/presentation.xml": '<presentation xmlns:r="urn:r"><sldId id="10" r:id="b"/><sldId r:id="a"/><sldId r:id="c"/></presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="/ppt/slides/slide2.xml"/><Relationship Id="c" TargetMode="External" Target="slides/slide3.xml"/></Relationships>',
    "ppt/slides/slide1.xml": "<sld><p><t>Two</t></p></sld>",
    "ppt/slides/slide2.xml": "<sld><p><t>O</t><t>ne</t></p></sld>",
    "ppt/slides/slide3.xml": "<sld><p><t>external</t></p></sld>",
    "ppt/notesSlides/notesSlide1.xml": "<p><t>notes</t></p>",
  })
  expect(pages.map(page => page.rows)).toEqual([[["One"]], [["Two"]]])
})

test("Excel keeps empty columns, shared strings and cached results while ignoring hidden sheets and formulas", () => {
  expect(officePreview({
    "xl/workbook.xml": '<workbook xmlns:r="urn:r"><sheet name="Q1" r:id="a"/><sheet name="Q2" state="hidden" r:id="b"/></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": '<sst><si><r><t>Net </t></r><r><t>profit</t></r></si></sst>',
    "xl/worksheets/sheet1.xml": '<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="C1"><f>SUM(A1:B1)</f><v>24</v></c><c r="D1" t="inlineStr"><is><t>USD</t></is></c></row></worksheet>',
    "xl/worksheets/sheet2.xml": '<worksheet><row><c><v>hidden</v></c></row></worksheet>',
  })).toEqual([{name:"Q1",rows:[["Net profit", "", "24", "USD"]]}])
})

test("OpenDocument tables bound repeated cells and reject active XML", () => {
  const xml = '<document><body><spreadsheet><table name="Items"><table-row><table-cell number-columns-repeated="99999999">A</table-cell></table-row></table></spreadsheet></body></document>'
  expect(officePreview({"content.xml": xml})[0].rows[0]).toHaveLength(32)
  expect(() => officePreview({"content.xml": "<!DOCTYPE document>" + xml})).toThrow()
})

test("does not include notes, deleted text, hidden slides or blank shared string references", () => {
  expect(officePreview({
    "content.xml": "<doc><body><presentation><page><p>visible</p><notes><p>speaker</p></notes><tracked-changes><p>old</p></tracked-changes></page></presentation></body></doc>",
  })[0].rows).toEqual([["visible"]])
  expect(officePreview({
    "ppt/presentation.xml": '<show xmlns:r="urn:r"><sldId r:id="a"/></show>',
    "ppt/_rels/presentation.xml.rels": '<rels><Relationship Id="a" Target="slides/slide1.xml"/></rels>',
    "ppt/slides/slide1.xml": '<slide show="false"><p><t>hidden</t></p></slide>',
  })).toEqual([])
  expect(officePreview({
    "xl/workbook.xml": '<book xmlns:r="urn:r"><sheet r:id="a"/></book>',
    "xl/_rels/workbook.xml.rels": '<rels><Relationship Id="a" Target="worksheets/sheet1.xml"/></rels>',
    "xl/sharedStrings.xml": "<sst><si><t>unreferenced</t></si></sst>",
    "xl/worksheets/sheet1.xml": '<sheet><row><c t="s"/><c t="s"><v> </v></c></row></sheet>',
  })[0].rows).toEqual([["", ""]])
})

test("Excel does not duplicate phonetic guides in shared or inline strings", () => {
  const runs = '<r><t>東</t></r><r><t>京</t></r><rPh sb="0" eb="2"><t>とうきょう</t></rPh>'
  expect(officePreview({
    "xl/workbook.xml": '<book xmlns:r="urn:r"><sheet r:id="a"/></book>',
    "xl/_rels/workbook.xml.rels": '<rels><Relationship Id="a" Target="worksheets/sheet1.xml"/></rels>',
    "xl/sharedStrings.xml": '<sst><si>' + runs + '</si></sst>',
    "xl/worksheets/sheet1.xml": '<sheet><row><c t="s"><v>0</v></c><c t="inlineStr"><is>' + runs + '</is></c></row></sheet>',
  })[0].rows).toEqual([["東京", "東京"]])
})

test("ODS expands repeated rows only within the 200-row excerpt", () => {
  const first = '<table-row number-rows-repeated="3"><table-cell>A</table-cell></table-row>'
  const rest = '<table-row number-rows-repeated="9999999"><table-cell>B</table-cell></table-row>'
  const xml = '<doc><body><spreadsheet><table>' + first + rest + '</table></spreadsheet></body></doc>'
  const rows = officePreview({"content.xml":xml})[0].rows
  expect(rows.slice(0, 4)).toEqual([["A"], ["A"], ["A"], ["B"]])
  expect(rows).toHaveLength(200)
})

#region Usings
using System;
using System.Linq;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
#endregion


public class ManipulateText
{
    public static string Evaluate(string fileContents)
    {
	    XDocument xDoc = XDocument.Parse(fileContents);

		// An example loop: foreach (XElement element in xDoc.Descendants("give_a_valid_name"))
        // An example loop: {
			// Do something with the: element.Attribute("some_name").Value;
        // An example loop: }

        return xDoc.ToString();
    }
}
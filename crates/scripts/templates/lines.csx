#region Usings
using System;
using System.Linq;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
#endregion


public class ManipulateLineLines
{
    public static string Evaluate(List<string> fileLines)
    {
        string result = string.Empty;
        // insert code here..
        for (int i = 0; i < fileLines.Count; i++)
        {
           // A sample: fileLines[i] = fileLines[i]; // NOTE: Line manipulation must be added..
        }

        result = string.Concat(fileLines); // concatenate the result lines.. 
        return result;
    }
}
